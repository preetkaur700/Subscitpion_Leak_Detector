import SourceBadge from "./SourceBadge";

/**
 * Multi-Source Provenance Badges Component
 *
 * Dynamically handles:
 * - Single source: displays "Source: [Gmail]"
 * - Multiple sources: displays "Linked from X sources [Gmail] [Manual]"
 * - Missing/empty source: displays "Source unavailable"
 * - Wrapping on mobile / small screens
 */
export default function SourceBadges({
  sources = [],
  source = null,
  showProvenanceText = true,
  size = "sm",
  className = "",
}) {
  // Normalize sources input (support array, single string, or fallback)
  let list = [];
  if (Array.isArray(sources) && sources.length > 0) {
    list = sources;
  } else if (source) {
    list = [source];
  } else if (typeof sources === "string" && sources) {
    list = [sources];
  }

  // Deduplicate and filter falsy
  const uniqueSources = [...new Set(list.filter(Boolean))];

  if (uniqueSources.length === 0) {
    return (
      <div className={`source-badges-container ${className}`}>
        <span className="source-provenance-text unavailable">
          Source unavailable
        </span>
      </div>
    );
  }

  const isMultiSource = uniqueSources.length > 1;

  return (
    <div className={`source-badges-container ${className}`}>
      {showProvenanceText && (
        <span
          className={`source-provenance-text ${isMultiSource ? "multi" : "single"}`}
        >
          {isMultiSource
            ? `Linked from ${uniqueSources.length} sources`
            : "Source:"}
        </span>
      )}
      <div className="source-badges-list">
        {uniqueSources.map((src) => (
          <SourceBadge key={src} source={src} size={size} />
        ))}
      </div>
    </div>
  );
}
