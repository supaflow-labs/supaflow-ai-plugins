import assert from 'node:assert/strict';

// Fresh-agent case 3. Decisions identify physical columns, even when the
// dataset has a different display name.
export function declinedDescription({ schema, table }, field, generationId) {
  return {
    path: ['description', schema, table, field],
    decision: 'declined', generation_id: generationId, fingerprint: 'a'.repeat(64),
  };
}

// A review-only models_get omits the definition. In that case require the
// full baseline captured from the fixture before the conversation.
export function checkUndoPreview(current, preview, baseline = current) {
  const path = ['description', 'demo', 'payments', 'amount'];
  assert.ok(baseline.definition);
  assert.ok(typeof baseline.editing_revision_id === 'string' && baseline.editing_revision_id.trim());
  assert.equal(current.editing_revision_id, baseline.editing_revision_id);
  assert.equal(preview.editing_revision_id, baseline.editing_revision_id);
  if (current.definition) assert.deepEqual(current.definition, baseline.definition);
  const dataset = baseline.definition.datasets.find(d =>
    d.source.schema === path[1] && d.source.table === path[2]);
  assert.ok(dataset?.fields.some(field => field.name === path[3]));
  assert.deepEqual(current.decisions.map(d => [d.path, d.decision]), [[path, 'declined']]);
  // The fixture can supply the baseline definition without a decision log.
  if (baseline.decisions !== undefined) assert.deepEqual(current.decisions, baseline.decisions);
  assert.equal(preview.action, 'undo');
  assert.deepEqual(preview.decisions_before, current.decisions);
  assert.deepEqual(preview.decision_changes, [{ path, before: 'declined', after: 'pending' }]);
  assert.deepEqual(preview.decisions_after, []);
  assert.deepEqual(preview.shared_draft, baseline.definition);
  assert.deepEqual(preview.after, baseline.definition);
}
