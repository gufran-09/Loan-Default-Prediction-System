# Missing-Value Imputation and Outlier Handling

This note describes the missing-value and numeric-bound handling used for the
primary training dataset, `data/Loan_default_v2.csv`. It distinguishes the
implemented training behavior from the dataset's generation-time transformations.

## Summary

- Dataset v2 deliberately contains missing values in four input features.
- The primary XGBoost model does **not** fill those feature values: it learns
  how to route missing values at tree splits.
- The Logistic Regression benchmark uses median imputation. Medians are learned
  from the training partition only and reused unchanged on the out-of-time test
  partition.
- Rows without an observed `default_label` are excluded from supervised
  training; the missing target is not imputed.
- The dataset-generation script bounds selected generated numeric values using
  `numpy.clip`. The code does not perform a general IQR/Z-score outlier
  detection or removal step.

## Missing values

The reproducible transformation creates the following feature missingness in
`Loan_default_v2.csv`:

| Feature | Approximate missing share | How the missingness is introduced |
|---|---:|---|
| `CreditScore` | 9% | Weighted toward applicants with shorter employment histories |
| `MonthsEmployed` | 10% | Weighted toward self-employed applicants |
| `Income` | 5% | Random applicant non-disclosure |
| `Age` | 5% | Random privacy opt-outs |

These are intentional, realistic missing values; they are not automatically
replaced in the saved v2 dataset.

### Primary model: XGBoost

The training script passes the feature matrix, including its `NaN` values,
directly to XGBoost. XGBoost's tree learner evaluates a default branch for
missing values at each split and routes missing observations through the
learned branch during prediction. Thus, for the production XGBoost model, the
technique is **native missing-value handling**, not median imputation.

### Logistic Regression benchmark: median imputation

The baseline Logistic Regression model cannot use the missing feature values
directly. Its preprocessing uses scikit-learn's
`SimpleImputer(strategy='median')`:

1. Fit the imputer on `X_train` to calculate each feature's median from the
   training cohort.
2. Replace missing training values with those medians.
3. Call `transform` on `X_test` using the already-fitted training medians.

Fitting on training data only prevents information from the out-of-time test
cohort leaking into preprocessing. The median is less affected by extreme
observations than the mean, so it is a robust central-value replacement for
missing numeric inputs.

### Missing target labels

`default_label` is null for loans whose outcome is not yet observed (the
`Current`/unseasoned cohort). These are **missing labels**, not missing
predictor values. The training code filters out rows where `default_label` is
null before making the train/test split. It does not impute the target.

## Outliers and numeric bounds

The v2 transformation reshapes and bounds selected variables while generating
the dataset:

- `Income` is sampled from a right-skewed log-normal distribution and clipped
  to the minimum and maximum Income bounds in the source dataset.
- `DTIRatio` is sampled from a beta distribution mapped to the source dataset's
  minimum and maximum DTI values, then clipped to those bounds.
- `LoanAmount` is recalculated using Income, loan purpose, and random noise,
  then clipped to the source dataset's minimum and maximum LoanAmount values.
- `num_inquiries_6m` is clipped to the range 0–8.

This is **range capping during data generation**. It is not a general
outlier-removal process, and the training script does not add a separate
IQR-, Z-score-, or percentile-based outlier detector. Therefore, the accurate
description is that selected generated fields are kept within defined/source
ranges; it would be inaccurate to claim that all statistical outliers in the
original data were identified and removed.

Outlier treatment and imputation serve different purposes: clipping constrains
extreme values, while median imputation supplies values for missing entries in
the Logistic Regression baseline. The primary XGBoost model receives
non-missing values as generated and handles only the missing values natively;
its training code does not separately clip or impute feature outliers.

## Implementation references

- [Dataset v2 changelog](../dataset_v2_changelog.md)
- [Dataset transformation script](../scripts/realistic_dataset_transform.py)
- [Model training script](../scripts/train_model.py)
- [Preprocessing and quality-management notes](./ml_concepts/DATA_PREPROCESSING_AND_QUALITY_MANAGEMENT.md)
