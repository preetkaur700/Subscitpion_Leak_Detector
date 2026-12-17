import { FaBars } from "react-icons/fa";
import { Link } from "react-router-dom";
import BrandLogo from "../BrandLogo";
import "../../styles/pageLayout.css";

/** Shared page heading and account controls layout used across the dashboard. */
export default function PageHeader({ title, subtitle, Icon, onToggleSidebar, children, className = "", controlsClassName = "" }) {
  return (
    <header className={`unified-page-header payments-header ${className}`.trim()}>
      <div className="unified-page-topbar dashboard-topbar">
        <div className="unified-page-heading dashboard-topbar-left">
          <button
            type="button"
            className="unified-page-menu"
            onClick={onToggleSidebar}
            aria-label="Open navigation menu"
          >
            <FaBars aria-hidden="true" />
          </button>
          <span className="payments-title-icon" aria-hidden="true"><Icon /></span>
          <div className="unified-page-heading-copy">
            <h1 className="dashboard-page-title">{title}</h1>
            <p className="dashboard-page-subtitle">{subtitle}</p>
          </div>
        </div>
        <Link className="unified-page-brand" to="/dashboard" aria-label="SubSense AI home">
          <BrandLogo variant="horizontal" size="sm" />
        </Link>
        <span className="unified-page-mobile-spacer" aria-hidden="true" />
        <div className={`unified-page-controls dashboard-topbar-right payments-global-controls ${controlsClassName}`.trim()}>
          {children}
        </div>
      </div>
    </header>
  );
}
