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
  employerName?: string
  confidenceScore: number
  rawTextSnippets: string[]
}

const INCOME_LABEL_RE =
  /(?:net\s+wages\s+paid|monthly\s+gross\s+salary|gross\s+salary|net\s+monthly\s+pay|monthly\s+income|monthly\s+pay|gross\s+pay|net\s+pay|net\s+take[\-\s]?home(?:\s+deposit)?|earned\s+wages|salary|wages)/i

const AMOUNT_RE = /(?:₹|Rs\.?|INR|\$)?\s*([\d,]+(?:\.\d{1,2})?)/g

function parseAmountCandidates(text: string): number[] {
  const results: number[] = []
  let m: RegExpExecArray | null
  const re = new RegExp(AMOUNT_RE.source, 'g')
  while ((m = re.exec(text)) !== null) {
    const val = parseFloat(m[1].replace(/,/g, ''))
    if (Number.isFinite(val) && val > 500 && val < 5000000) {
      results.push(Math.round(val))
    }
  }
  return results
}

function extractMonthlyPayslipsFromLines(lines: string[]): ExtractedPayslipEntry[] {
  // Split into sections if multiple payslips appear in one PDF (e.g. "PAY SLIP FOR THE MONTH OF : NOVEMBER 2018")
  const sections: { label: string; lines: string[] }[] = []
  let current: { label: string; lines: string[] } | null = null

  for (const line of lines) {
    const headerMatch = line.match(/pay\s*slip\s*for\s*(?:the\s*)?month\s*of\s*[:\-]?\s*(.+)/i)
    if (headerMatch) {
      if (current) sections.push(current)
      current = { label: headerMatch[1].trim(), lines: [line] }
    } else if (current) {
      current.lines.push(line)
    }
  }
  if (current) sections.push(current)

  const targetSections = sections.length > 0 ? sections : [{ label: 'Payslip', lines }]
  const extracted: ExtractedPayslipEntry[] = []

  for (let sIdx = 0; sIdx < targetSections.length; sIdx++) {
    const sec = targetSections[sIdx]
    let found: number | undefined

    // Priority 1: Explicit Net Wages Paid / Monthly Gross Salary / Net Pay (same line or next 2 lines)
    for (let i = 0; i < sec.lines.length; i++) {
      const line = sec.lines[i]
      if (/\b(?:pay\s*period|pay\s*date|payroll\s*id|date\s*of\s*joining|pf\s*a\/c|esiacno|uan)\b/i.test(line)) {
        continue
      }
      if (INCOME_LABEL_RE.test(line)) {
        const afterLabel = line.replace(INCOME_LABEL_RE, '')
        const sameLine = parseAmountCandidates(afterLabel)
        if (sameLine.length > 0) {
          found = sameLine[sameLine.length - 1]
          break
        }
        // Check next 1-2 lines (common in table cells like "NET WAGES PAID" followed by "₹ 13510.00")
        for (let j = 1; j <= 2 && i + j < sec.lines.length; j++) {
          const nextCandidates = parseAmountCandidates(sec.lines[i + j])
          if (nextCandidates.length > 0) {
            found = nextCandidates[0]
            break
          }
        }
        if (found !== undefined) break
      }
    }

    // Priority 2: Standalone currency line like "₹ 13510.00" or "Rs. 15,000.00"
    if (found === undefined) {
      for (const line of sec.lines) {
        if (/(?:₹|Rs\.?|INR)\s*[\d,]+(?:\.\d{1,2})?/i.test(line)) {
          const cands = parseAmountCandidates(line)
          if (cands.length > 0) {
            found = cands[0]
            break
          }
        }
      }
    }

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
    const averageIncome =
      payslips.length > 0
        ? Math.round(payslips.reduce((sum, p) => sum + p.monthlyIncome, 0) / payslips.length)
        : undefined

    return {
      monthlyIncome: averageIncome,
      averageIncome,
      monthsDetected: payslips.length,
      payslips,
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
