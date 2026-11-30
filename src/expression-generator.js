// Classic Time-Series & Vector Expression Generator
// Pure, foundational single-variable alpha sweeps (first/basic simulation concept)

export const DEFAULT_DAYS = [30, 60, 100, 120, 150, 200, 250];

export const MATRIX_OPERATORS = [
  { id: 'ts_rank', name: 'Time-Series Rank', template: (f, d) => `ts_rank(${f}, ${d})` },
  { id: 'ts_zscore', name: 'Time-Series Z-Score', template: (f, d) => `ts_zscore(${f}, ${d})` },
  { id: 'ts_delta', name: 'Time-Series Delta', template: (f, d) => `ts_delta(${f}, ${d})` },
  { id: 'ts_mean', name: 'Time-Series Mean', template: (f, d) => `ts_mean(${f}, ${d})` },
  { id: 'ts_decay_linear', name: 'Time-Series Decay Linear', template: (f, d) => `ts_decay_linear(${f}, ${d})` },
  { id: 'ts_av_diff', name: 'Time-Series Average Difference', template: (f, d) => `ts_av_diff(${f}, ${d})` },
  { id: 'ts_backfill', name: 'Time-Series Backfill', template: (f, d) => `ts_backfill(${f}, ${d})` }
];

export const VECTOR_OPERATORS = [
  { id: 'vec_avg', name: 'Vector Average', template: (f) => `vec_avg(${f})` },
  { id: 'vec_sum', name: 'Vector Sum', template: (f) => `vec_sum(${f})` },
  { id: 'vec_choose_first', name: 'Vector Choose First', template: (f) => `vec_choose_first(${f})` }
];

export class ClassicExpressionGenerator {
  constructor(options = {}) {
    this.days = (options.days || [...DEFAULT_DAYS])
      .map(Number)
      .filter(d => Number.isFinite(d) && d > 0 && d < 500);
    if (this.days.length === 0) this.days = [...DEFAULT_DAYS];

    this.enabledOperators = Array.isArray(options.operators) && options.operators.length > 0
      ? [...options.operators]
      : MATRIX_OPERATORS.map(o => o.id);

    this.includeInverted = options.includeInverted === true;
  }

  updateConfig(options = {}) {
    if (Array.isArray(options.days)) {
      const valid = options.days.map(Number).filter(d => Number.isFinite(d) && d > 0 && d < 500);
      if (valid.length > 0) this.days = valid;
    }
    if (Array.isArray(options.operators)) {
      this.enabledOperators = [...options.operators];
    }
    if (typeof options.includeInverted === 'boolean') {
      this.includeInverted = options.includeInverted;
    }
  }

  generateForField(field, settings = null) {
    const expressions = [];
    const isVector = field.type === 'VECTOR';
    const fieldId = field.id;
    const datasetId = field.dataset?.id || 'custom';

    const rawDays = Array.isArray(settings?.days)
      ? settings.days.map(Number).filter(d => Number.isFinite(d) && d > 0 && d < 500)
      : [];
    const activeDays = rawDays.length > 0 ? rawDays : this.days;
    const activeOps = Array.isArray(settings?.operators) ? settings.operators : this.enabledOperators;
    const includeInv = typeof settings?.includeInverted === 'boolean'
      ? settings.includeInverted
      : this.includeInverted;

    const pushCandidate = (candidate) => {
      expressions.push({ ...candidate, settings: settings ? { ...settings } : null });
      if (includeInv) {
        expressions.push({
          ...candidate,
          code: `-1 * (${candidate.code})`,
          operator: `inv_${candidate.operator}`,
          inverted: true,
          description: `Inverted: ${candidate.description}`,
          settings: settings ? { ...settings } : null
        });
      }
    };

    if (!isVector) {
      pushCandidate({
        code: fieldId,
        fieldId,
        datasetId,
        fieldType: 'MATRIX',
        operator: 'identity',
        days: null,
        inverted: false,
        description: `Raw matrix field: ${fieldId}`
      });

      for (const op of MATRIX_OPERATORS) {
        if (!activeOps.includes(op.id)) continue;
        for (const days of activeDays) {
          pushCandidate({
            code: op.template(fieldId, days),
            fieldId,
            datasetId,
            fieldType: 'MATRIX',
            operator: op.id,
            days,
            inverted: false,
            description: `${op.id} over ${days} days`
          });
        }
      }
    } else {
      for (const vOp of VECTOR_OPERATORS) {
        const vecCode = vOp.template(fieldId);
        pushCandidate({
          code: vecCode,
          fieldId,
          datasetId,
          fieldType: 'VECTOR',
          operator: vOp.id,
          days: null,
          inverted: false,
          description: `Vector aggregation ${vOp.id}`
        });

        for (const op of MATRIX_OPERATORS) {
          if (!activeOps.includes(op.id)) continue;
          for (const days of activeDays) {
            pushCandidate({
              code: op.template(vecCode, days),
              fieldId,
              datasetId,
              fieldType: 'VECTOR',
              operator: `${vOp.id}+${op.id}`,
              days,
              inverted: false,
              description: `${op.id} of ${vOp.id} over ${days} days`
            });
          }
        }
      }
    }

    return expressions;
  }
}

