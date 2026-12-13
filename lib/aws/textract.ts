import { TextractClient, DetectDocumentTextCommand } from '@aws-sdk/client-textract'
import { PDFDocument } from 'pdf-lib'

let textractClient: TextractClient | null = null

function getClient() {
  if (!textractClient) {
    textractClient = new TextractClient({
      region: process.env.AWS_REGION || 'ap-southeast-2',
    })
  }
  return textractClient
}

export interface ExtractedPayslipEntry {
  label: string
  monthlyIncome: number
  confidenceScore: number
}

export interface ExtractedIncomeData {
  monthlyIncome?: number
  averageIncome?: number
  monthsDetected?: number
  payslips?: ExtractedPayslipEntry[]
  employeeName?: string
  employerName?: string
  confidenceScore: number
  rawTextSnippets: string[]
}

const PRIMARY_INCOME_LABEL_RE =
  /(?:net\s+wages\s+paid|net\s+monthly\s+pay|net\s+pay|net\s+take[\-\s]?home(?:\s+deposit)?|monthly\s+gross\s+salary|monthly\s+income|monthly\s+pay|gross\s+salary|gross\s+pay)/i

const FALLBACK_INCOME_LABEL_RE = /(?:earned\s+wages|salary|wages)/i

const AMOUNT_RE = /(?:₹|Rs\.?|INR|\$)?\s*([\d,]+(?:\.\d{1,2})?)/g

function parseAmountCandidates(text: string): number[] {
  const results: number[] = []
  let m: RegExpExecArray | null
  const re = new RegExp(AMOUNT_RE.source, 'g')
  while ((m = re.exec(text)) !== null) {
    const raw = m[1].replace(/,/g, '')
    // Skip 4-digit years like 2018 or 2026 unless formatted with decimals or commas
    if (/^(?:19|20)\d{2}$/.test(raw) && !m[1].includes(',')) continue
    const val = parseFloat(raw)
    if (Number.isFinite(val) && val >= 1000 && val < 5000000) {
      results.push(Math.round(val))
    }
  }
  return results
}

function matchLabelInLines(secLines: string[], labelRe: RegExp): number | undefined {
  for (let i = 0; i < secLines.length; i++) {
    const line = secLines[i]
    if (/\b(?:pay\s*period|pay\s*date|payroll\s*id|date\s*of\s*joining|pf\s*a\/c|esiacno|uan|deductions|total\s*ded)\b/i.test(line)) {
      continue
    }
    if (labelRe.test(line)) {
      const afterLabel = line.replace(labelRe, '')
      const sameLine = parseAmountCandidates(afterLabel)
      if (sameLine.length > 0) {
        return sameLine[sameLine.length - 1]
      }
      // Check next up to 8 lines (handles table layouts where ₹ 13510.00 is below NET WAGES PAID)
      for (let j = 1; j <= 8 && i + j < secLines.length; j++) {
        const nextLine = secLines[i + j]
        if (/\b(?:total\s*ded|epf|esi|tds|advance|loan\s*rec|ince\/bonus|bonus|mobile|fest)\b/i.test(nextLine)) continue
        const nextCandidates = parseAmountCandidates(nextLine)
        if (nextCandidates.length > 0) {
          return nextCandidates[0]
        }
      }
    }
  }
  return undefined
}

function findIncomeInSection(secLines: string[]): number | undefined {
  // Priority 1: Explicit Net Wages Paid / Net Pay / Monthly Gross Salary
  const primary = matchLabelInLines(secLines, PRIMARY_INCOME_LABEL_RE)
  if (primary !== undefined) return primary

  // Priority 2: Standalone currency line like "₹ 13510.00" or "Rs. 15,000.00"
  for (const line of secLines) {
    if (/(?:₹|Rs\.?|INR)\s*[\d,]+(?:\.\d{1,2})?/i.test(line)) {
      const cands = parseAmountCandidates(line)
      if (cands.length > 0) return cands[0]
    }
  }

  // Priority 3: Generic fallback (Earned Wages / Salary / Wages)
  const fallback = matchLabelInLines(secLines, FALLBACK_INCOME_LABEL_RE)
  if (fallback !== undefined) return fallback

  // Priority 4: BASIC salary line (e.g., "BASIC 15000.00")
  for (let i = 0; i < secLines.length; i++) {
    if (/\bBASIC\b/i.test(secLines[i])) {
      const cands = parseAmountCandidates(secLines[i])
      if (cands.length > 0) return cands[0]
      if (i + 1 < secLines.length) {
        const nextCands = parseAmountCandidates(secLines[i + 1])
        if (nextCands.length > 0) return nextCands[0]
      }
    }
  }

  return undefined
}

function extractMonthlyPayslipsFromLines(lines: string[]): ExtractedPayslipEntry[] {
  // Split into sections if multiple payslips appear in one PDF (e.g. "PAY SLIP FOR THE MONTH OF : NOVEMBER 2018")
  const sections: { label: string; lines: string[] }[] = []
  let current: { label: string; lines: string[] } | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const headerMatch = line.match(/pay\s*slip\s*for\s*(?:the\s*)?month\s*of\s*[:\-]?\s*(.*)/i)
    if (headerMatch) {
      if (current) sections.push(current)
      let label = (headerMatch[1] || '').trim()
      if (!label && i + 1 < lines.length) {
        label = lines[i + 1].trim()
      }
      current = { label: label || `Month ${sections.length + 1}`, lines: [line] }
    } else if (current) {
      current.lines.push(line)
    }
  }
  if (current) sections.push(current)

  // Also check if multiple "NET WAGES PAID" / "NET PAY" occurrences appear even without repeated headers
  if (sections.length <= 1) {
    const netIndices: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (/\b(?:net\s+wages\s+paid|net\s+monthly\s+pay|monthly\s+gross\s+salary)\b/i.test(lines[i])) {
        netIndices.push(i)
      }
    }
    if (netIndices.length > 1) {
      const multiEntries: ExtractedPayslipEntry[] = []
      for (let k = 0; k < netIndices.length; k++) {
        const idx = netIndices[k]
        const slice = lines.slice(idx, Math.min(lines.length, idx + 9))
        const amt = findIncomeInSection(slice)
        if (amt !== undefined) {
          multiEntries.push({
            label: `Month ${k + 1}`,
            monthlyIncome: amt,
            confidenceScore: 0.94,
          })
        }
      }
      if (multiEntries.length > 1) return multiEntries
    }
  }

  const targetSections = sections.length > 0 ? sections : [{ label: 'Payslip', lines }]
  const extracted: ExtractedPayslipEntry[] = []

  for (let sIdx = 0; sIdx < targetSections.length; sIdx++) {
    const sec = targetSections[sIdx]
    const found = findIncomeInSection(sec.lines)
    if (found !== undefined) {
      extracted.push({
        label: sec.label || `Month ${sIdx + 1}`,
        monthlyIncome: found,
        confidenceScore: 0.94,
      })
    }
  }

  return extracted
}

function extractEmployeeName(lines: string[]): string | undefined {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const m = line.match(/^(?:name\s+of\s+(?:the\s+)?employee|employee\s+name)\s*[:\-]?\s*(.*)$/i)
    if (m) {
      const inline = (m[1] || '').trim()
      if (inline && inline.length >= 3 && !/date|id\.?no|father/i.test(inline)) {
        return inline
      }
      if (i + 1 < lines.length) {
        const nextLine = lines[i + 1].trim()
        if (nextLine && nextLine.length >= 3 && !/date|id\.?no|father|pf\s*a\/c/i.test(nextLine)) {
          return nextLine
        }
      }
    }
  }
  return undefined
}

async function detectLinesForSingleDocument(client: TextractClient, bytes: Uint8Array): Promise<string[]> {
  const command = new DetectDocumentTextCommand({
    Document: { Bytes: bytes },
  })
  const response = await client.send(command)
  return (response.Blocks || [])
    .filter((b) => b.BlockType === 'LINE' && b.Text)
    .map((b) => b.Text as string)
}

/**
 * Parses single-page or multi-page financial payslips / tax documents using Amazon Textract.
 * Automatically splits multi-page PDFs per page for synchronous Textract DetectDocumentText.
 */
export async function parseBorrowerIncomeDocument(documentBytes: Uint8Array): Promise<ExtractedIncomeData> {
  try {
    const client = getClient()
    const isPdf =
      documentBytes.length >= 4 &&
      documentBytes[0] === 0x25 &&
      documentBytes[1] === 0x50 &&
      documentBytes[2] === 0x44 &&
      documentBytes[3] === 0x46

    let allLines: string[] = []

    if (isPdf) {
      const pdfDoc = await PDFDocument.load(documentBytes, { ignoreEncryption: true })
      const pageCount = pdfDoc.getPageCount()

      if (pageCount > 1) {
        const pageLineArrays = await Promise.all(
          Array.from({ length: pageCount }, async (_, pageIndex) => {
            const singleDoc = await PDFDocument.create()
            const [copiedPage] = await singleDoc.copyPages(pdfDoc, [pageIndex])
            singleDoc.addPage(copiedPage)
            const singleBytes = await singleDoc.save()
            return detectLinesForSingleDocument(client, singleBytes)
          })
        )
        allLines = pageLineArrays.flat()
      } else {
        allLines = await detectLinesForSingleDocument(client, documentBytes)
      }
    } else {
      allLines = await detectLinesForSingleDocument(client, documentBytes)
    }

    const payslips = extractMonthlyPayslipsFromLines(allLines)
    const employeeName = extractEmployeeName(allLines)
    const averageIncome =
      payslips.length > 0
        ? Math.round(payslips.reduce((sum, p) => sum + p.monthlyIncome, 0) / payslips.length)
        : undefined

    return {
      monthlyIncome: averageIncome,
      averageIncome,
      monthsDetected: payslips.length,
      payslips,
      employeeName,
      confidenceScore: payslips.length > 0 ? 0.94 : 0,
      rawTextSnippets: allLines.slice(0, 12),
    }
  } catch (err) {
    console.warn('[AWS Textract] Document detection error:', err)
    return {
      monthlyIncome: undefined,
      confidenceScore: 0,
      rawTextSnippets: [],
    }
  }
}
