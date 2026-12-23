import { diagnosticExcerpt } from "../../../core/excerpt.js";

// Only the request view changes. Keep line offsets into the original for recall.
export function bashExcerpt(text, id, limit) {
  return diagnosticExcerpt(text, id, limit, "flow_recall");
}
