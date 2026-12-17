import React from "react";
import "./BrandLogo.css";

/**
 * Official Brand Emblem SVG Icon
 */
export function BrandIcon({ size = 38, className = "", style = {} }) {
  return (
    <svg
      width={size}
      height={(size * 46) / 48}
      viewBox="0 0 48 46"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`brand-icon-svg ${className}`}
      style={{ flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ss-brand-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#863bff" />
          <stop offset="50%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#9333ea" />
        </linearGradient>
        <filter id="ss-blur-b" width="60" height="42" x="-20" y="16" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feGaussianBlur stdDeviation="6" />
        </filter>
        <filter id="ss-glow-p" width="40" height="44" x="18" y="10" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feGaussianBlur stdDeviation="4.5" />
        </filter>
        <mask id="ss-s-mask" width="48" height="46" x="0" y="0" maskUnits="userSpaceOnUse">
          <path
            fill="#ffffff"
            d="M25.946 44.938c-.664.845-2.021.375-2.021-.698V33.937a2.26 2.26 0 0 0-2.262-2.262H10.287c-.92 0-1.456-1.04-.92-1.788l7.48-10.471c1.07-1.497 0-3.578-1.842-3.578H1.237c-.92 0-1.456-1.04-.92-1.788L10.013.474c.214-.297.556-.474.92-.474h28.894c.92 0 1.456 1.04.92 1.788l-7.48 10.471c-1.07 1.498 0 3.579 1.842 3.579h11.377c.943 0 1.473 1.088.89 1.83L25.947 44.94z"
          />
        </mask>
      </defs>

      {/* Stylized geometric S base shape */}
      <path
        fill="url(#ss-brand-grad)"
        d="M25.946 44.938c-.664.845-2.021.375-2.021-.698V33.937a2.26 2.26 0 0 0-2.262-2.262H10.287c-.92 0-1.456-1.04-.92-1.788l7.48-10.471c1.07-1.497 0-3.578-1.842-3.578H1.237c-.92 0-1.456-1.04-.92-1.788L10.013.474c.214-.297.556-.474.92-.474h28.894c.92 0 1.456 1.04.92 1.788l-7.48 10.471c-1.07 1.498 0 3.579 1.842 3.579h11.377c.943 0 1.473 1.088.89 1.83L25.947 44.94z"
      />

      {/* Internal electric glows & depth ellipses */}
      <g mask="url(#ss-s-mask)">
        <ellipse cx="5.5" cy="14.7" rx="5.5" ry="14.7" fill="#ede6ff" filter="url(#ss-blur-b)" transform="matrix(.00324 1 1 -.00324 -4.47 31.516)" />
        <ellipse cx="41.4" cy="6.3" rx="6" ry="9.7" fill="#9333ea" filter="url(#ss-glow-p)" transform="rotate(37.892 41.412 6.333)" />
        <ellipse cx="38.4" cy="32.4" rx="6" ry="15.3" fill="#9333ea" filter="url(#ss-glow-p)" transform="rotate(37.892 38.418 32.4)" />
        <ellipse cx="35.6" cy="29.9" rx="4.4" ry="29.1" fill="#7e14ff" transform="rotate(37.892 35.651 29.907)" />
      </g>
    </svg>
  );
}

/**
 * Universal SubSense AI Brand Logo Component
 *
 * @param {('full'|'horizontal'|'compact'|'icon')} variant
 *   - 'full': Icon + Brand Title + Subtitle or Tagline
 *   - 'horizontal': Icon + Brand Title (Single line)
 *   - 'compact' / 'icon': Standalone Emblem Icon
 * @param {('sm'|'md'|'lg'|'xl'|number)} size
 * @param {boolean|string} tagline (true shows "Detect • Track • Save")
 * @param {string} subtitle (defaults to "Smart Subscription Management")
 * @param {boolean} animated (adds subtle glow/pulse)
 * @param {function} onClick (optional click handler)
 */
export default function BrandLogo({
  variant = "full",
  size = "md",
  tagline = false,
  subtitle = "Smart Subscription Management",
  animated = false,
  className = "",
  style = {},
  onClick = null,
}) {
  const pixelSize =
    typeof size === "number"
      ? size
      : size === "sm"
      ? 28
      : size === "lg"
      ? 46
      : size === "xl"
      ? 56
      : 36; // md default

  const isClickable = typeof onClick === "function";

  const content = (
    <div
      className={`subsense-brand-logo variant-${variant} size-${typeof size === "string" ? size : "custom"} ${animated ? "logo-animated" : ""} ${className}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: variant === "icon" ? 0 : `${Math.round(pixelSize * 0.32)}px`,
        cursor: isClickable ? "pointer" : "default",
        userSelect: "none",
        ...style,
      }}
      onClick={onClick}
      role={isClickable ? "button" : "img"}
      tabIndex={isClickable ? 0 : undefined}
      onKeyDown={
        isClickable
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      aria-label="SubSense AI - Smart Subscription Management"
    >
      {/* 1. Emblem Icon */}
      <div className="subsense-logo-badge">
        <BrandIcon size={pixelSize} />
      </div>

      {/* 2. Text Brand Group */}
      {variant !== "icon" && variant !== "compact" && (
        <div className="subsense-logo-text-group">
          <div className="subsense-logo-title-row">
            <span className="subsense-logo-title">
              <span className="brand-sub">Sub</span>
              <span className="brand-sense">Sense</span>
            </span>
            <span className="subsense-ai-badge">AI</span>
          </div>

          {variant === "full" && (
            <div className="subsense-logo-tagline-row">
              {tagline ? (
                typeof tagline === "string" ? (
                  <span className="subsense-tagline-text">{tagline}</span>
                ) : (
                  <span className="subsense-tagline-pills">
                    <span className="tag-detect">Detect</span>
                    <span className="tag-bullet">•</span>
                    <span className="tag-track">Track</span>
                    <span className="tag-bullet">•</span>
                    <span className="tag-save">Save</span>
                  </span>
                )
              ) : (
                <span className="subsense-subtitle-text">{subtitle}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return content;
}
