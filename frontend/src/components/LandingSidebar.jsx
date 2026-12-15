import { useEffect } from "react";
import { Link } from "react-router-dom";
import BrandLogo from "./BrandLogo";
import {
  FaHome,
  FaSignInAlt,
  FaUserPlus,
  FaShieldAlt,
  FaBolt,
  FaTimes,
  FaArrowRight,
} from "react-icons/fa";

export default function LandingSidebar({
  isOpen,
  onClose,
  scrollToSection,
  handleHomeClick,
  navigate,
  currentPath,
}) {
  // Close sidebar on Escape key
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // Prevent background scrolling when sidebar is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  return (
    <>
      {/* Backdrop overlay */}
      <div
        className={`landing-sidebar-backdrop ${isOpen ? "open" : ""}`}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-out Sidebar Drawer */}
      <aside
        className={`landing-sidebar ${isOpen ? "open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation Sidebar"
      >
        {/* Sidebar Header */}
        <div className="landing-sidebar-header">
          <div
            className="landing-sidebar-brand"
            onClick={() => {
              onClose();
              handleHomeClick();
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClose();
                handleHomeClick();
              }
            }}
          >
            <BrandLogo variant="full" size="sm" subtitle="Smart Subscription Management" />
          </div>

          <button
            type="button"
            className="landing-sidebar-close-btn"
            onClick={onClose}
            aria-label="Close navigation sidebar"
          >
            <FaTimes />
          </button>
        </div>

        {/* Sidebar Navigation Items */}
        <div className="landing-sidebar-body">
          <div className="sidebar-section-title">Navigation Menu</div>

          <nav className="landing-sidebar-nav" aria-label="Sidebar Links">
            {/* 1. HOME LINK */}
            <button
              type="button"
              className={`landing-sidebar-link ${currentPath === "/" || currentPath === "/home" ? "active" : ""}`}
              onClick={() => {
                onClose();
                handleHomeClick();
              }}
            >
              <span className="sidebar-link-icon home-icon">
                <FaHome />
              </span>
              <div className="sidebar-link-content">
                <span className="sidebar-link-title">Home</span>
                <span className="sidebar-link-desc">Landing & overview</span>
              </div>
            </button>

            {/* 2. LOGIN LINK */}
            <button
              type="button"
              className={`landing-sidebar-link ${currentPath === "/login" ? "active" : ""}`}
              onClick={() => {
                onClose();
                navigate("/login");
              }}
            >
              <span className="sidebar-link-icon login-icon">
                <FaSignInAlt />
              </span>
              <div className="sidebar-link-content">
                <div className="sidebar-link-title-row">
                  <span className="sidebar-link-title">Login</span>
                  <span className="sidebar-tag tag-login">Sign In</span>
                </div>
                <span className="sidebar-link-desc">For returning members</span>
              </div>
            </button>

            {/* 3. REGISTER LINK */}
            <button
              type="button"
              className={`landing-sidebar-link register-highlight ${currentPath === "/register" ? "active" : ""}`}
              onClick={() => {
                onClose();
                navigate("/register");
              }}
            >
              <span className="sidebar-link-icon register-icon">
                <FaUserPlus />
              </span>
              <div className="sidebar-link-content">
                <div className="sidebar-link-title-row">
                  <span className="sidebar-link-title">Register</span>
                  <span className="sidebar-tag tag-new">New User</span>
                </div>
                <span className="sidebar-link-desc">Create your free account</span>
              </div>
            </button>

            {/* 4. SECURITY LINK - Fixed icon shape to match standard square rounded-rect */}
            <button
              type="button"
              className="landing-sidebar-link"
              onClick={() => {
                onClose();
                scrollToSection("security");
              }}
            >
              <span className="sidebar-link-icon sidebar-security-icon">
                <FaShieldAlt />
              </span>
              <div className="sidebar-link-content">
                <span className="sidebar-link-title">Security</span>
                <span className="sidebar-link-desc">OAuth & AES-256 encryption</span>
              </div>
            </button>

            {/* 5. FEATURES LINK */}
            <button
              type="button"
              className="landing-sidebar-link"
              onClick={() => {
                onClose();
                scrollToSection("features");
              }}
            >
              <span className="sidebar-link-icon features-icon">
                <FaBolt />
              </span>
              <div className="sidebar-link-content">
                <span className="sidebar-link-title">Features</span>
                <span className="sidebar-link-desc">Leak detector & price hikes</span>
              </div>
            </button>
          </nav>
        </div>

        {/* Sidebar Footer CTA */}
        <div className="landing-sidebar-footer">
          <div className="sidebar-cta-box">
            <button
              type="button"
              className="sidebar-cta-btn"
              onClick={() => {
                onClose();
                navigate("/register");
              }}
            >
              <span>Get Started</span>
              <FaArrowRight />
            </button>
            <div className="sidebar-cta-subtext">
              Already registered?{" "}
              <button
                type="button"
                className="sidebar-login-inline-btn"
                onClick={() => {
                  onClose();
                  navigate("/login");
                }}
              >
                Log in here
              </button>
            </div>
          </div>

          <div className="sidebar-legal-links">
            <Link to="/terms" onClick={onClose}>
              Terms
            </Link>
            <span>•</span>
            <Link to="/privacy" onClick={onClose}>
              Privacy
            </Link>
          </div>
        </div>
      </aside>
    </>
  );
}
