import {
  FaGoogle,
  FaGooglePlay,
  FaApple,
  FaKeyboard,
  FaCreditCard,
  FaUniversity,
  FaMobileAlt,
  FaLayerGroup,
} from "react-icons/fa";
import { formatSourceLabel } from "../../utils/sourceFormatter";

export { formatSourceLabel };

/**
 * Returns an appropriate icon element for a source, with safe fallback.
 */
function getSourceIcon(source) {
  const norm = String(source || "").toLowerCase().trim();

  if (norm === "gmail") return <FaGoogle aria-hidden="true" />;
  if (norm === "manual") return <FaKeyboard aria-hidden="true" />;
  if (norm === "google_play" || norm === "googleplay") return <FaGooglePlay aria-hidden="true" />;
  if (norm === "apple" || norm === "apple_app_store" || norm === "app_store") {
    return <FaApple aria-hidden="true" />;
  }
  if (norm.includes("bank") || norm.includes("aggregator")) {
    return <FaUniversity aria-hidden="true" />;
  }
  if (norm.includes("upi")) return <FaMobileAlt aria-hidden="true" />;
  if (norm.includes("card")) return <FaCreditCard aria-hidden="true" />;

  // Default dynamic fallback for any unknown future source
  return <FaLayerGroup aria-hidden="true" />;
}

/**
 * Dynamic Source Badge Component
 * Displays the provenance source with clean fintech badge styling.
 */
export default function SourceBadge({ source, size = "md", className = "" }) {
  if (!source) {
    return (
      <span className={`source-badge source-badge-unknown size-${size} ${className}`} title="Source unavailable">
        <FaLayerGroup aria-hidden="true" />
        <span>Source unavailable</span>
      </span>
    );
  }

  const label = formatSourceLabel(source);
  const safeClass = String(source).toLowerCase().replace(/[^a-z0-9]/g, "-");

  return (
    <span
      className={`source-badge source-badge-${safeClass} size-${size} ${className}`}
      title={`Source: ${label}`}
      aria-label={`Source: ${label}`}
    >
      {getSourceIcon(source)}
      <span>{label}</span>
    </span>
  );
}
