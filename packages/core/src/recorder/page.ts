/** What the injected recorder bundle needs from core: pure, no runner, no Node. */
export type { Geometry, SerializedElement, SerializedNode, SerializedText } from '../ports';
export * from './protocol';
export * from './selection';
export * from '../selectors';
export { scoreFingerprint, scoreParts, SCORE_WEIGHTS, type ScoreParts } from '../healing/score';
export { classifyFillElement, currentFillValue, FILL_KINDS, FILLABLE_KINDS, type FillKind } from '../fill-kind';
export { collapseWhitespace, defaultAttr } from '../convert';
export {
  describeUrlDiff,
  encodeValue,
  fillTemplate,
  templateParts,
  templateProblem,
  templateVariables,
  urlDiff,
  VARIABLE_NAME,
  type UrlDiff,
} from '../template';
export * from '../extension/protocol';
export type { AgentSubmit } from '../recipe/schema';
export { DEFAULT_MAX_RETRIES, DEFAULT_MAX_TURNS, FIELD_SCOPES, FIELD_TYPES, PAGINATE_KINDS, PAGINATION_KINDS, STEP_KINDS, STEP_UNTILS, STEP_WINDOWS, STOP_RULES, AGENT_SUBMIT, TAG_PATTERN, isValidTag } from '../recipe/constants';
