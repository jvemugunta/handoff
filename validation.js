// The rules for turning an AI extraction into a commitment someone can be held to.
// Badges, buttons, the edit panel and the ledger save all use these functions.

const CONFIDENCE_THRESHOLD = 70;

const PLACEHOLDER_OWNERS = new Set([
  'unassigned', 'not assigned', 'unknown', 'tbd', 'tba', 'tbc', 'to be decided', 'to be determined',
  'n/a', 'none', 'no one', 'nobody', 'someone', 'somebody', 'anyone', 'anybody', '?', '-',
]);

// The owner's name, or null when it is blank or only a placeholder. Names typed all in
// lower case get capitals ("chloe" becomes "Chloe"). Other spellings are left alone.
function cleanOwner(owner) {
  const name = typeof owner === 'string' ? owner.trim().replace(/\s+/g, ' ') : '';
  if (!name || PLACEHOLDER_OWNERS.has(name.toLowerCase())) return null;
  return name === name.toLowerCase() ? name.replace(/(^|[\s-])\p{L}/gu, (start) => start.toUpperCase()) : name;
}

function isValidDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
}

function isLowConfidence({ confidence }) {
  return !(Number.isFinite(confidence) && confidence >= CONFIDENCE_THRESHOLD && confidence <= 100);
}

// Every issue with a commitment, most serious first. `today` is the local date as YYYY-MM-DD.
function validateCommitment(item, today) {
  const issues = [];
  if (typeof item.text !== 'string' || !item.text.trim()) issues.push('missing_text');
  if (!cleanOwner(item.owner)) issues.push('missing_owner');
  // Some real commitments have no date. A person has to say so, so it is never just forgotten.
  if (!isValidDate(item.due_date) && item.no_due_date !== true) issues.push('missing_due_date');
  if (isLowConfidence(item)) issues.push('low_confidence');
  if (isValidDate(item.due_date) && item.due_date < today) issues.push('overdue');
  return issues;
}

const isMissingDetails = (item) =>
  validateCommitment(item, '').some((issue) => issue.startsWith('missing_'));

// Overdue is only a warning, so it doesn't count here
const needsReview = (item) => isMissingDetails(item) || isLowConfidence(item);

// Low confidence can be cleared only by a person ticking the acknowledgement
const canBeConfirmed = (item, acknowledged) =>
  !isMissingDetails(item) && (!isLowConfidence(item) || acknowledged === true);
