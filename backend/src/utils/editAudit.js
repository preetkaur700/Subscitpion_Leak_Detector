function parseObject(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function withUserCorrections(metadataValue, originalValues, updates) {
  const metadata = parseObject(metadataValue);
  const originals = { ...(metadata.original_values || {}) };
  const correctedFields = new Set(Array.isArray(metadata.user_corrected_fields) ? metadata.user_corrected_fields : []);
  const provenance = { ...(metadata.field_provenance || {}) };
  const correctedAt = new Date().toISOString();
  for (const [field, value] of Object.entries(updates)) {
    if (!(field in originals)) originals[field] = originalValues[field] ?? null;
    correctedFields.add(field);
    provenance[field] = { source: "user", corrected_at: correctedAt };
  }
  return {
    ...metadata,
    original_values: originals,
    user_corrected_fields: [...correctedFields],
    field_provenance: provenance,
  };
}

module.exports = { parseObject, withUserCorrections };
