import { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { logoutUser } from "../services/apiClient";
import LandingSidebar from "./LandingSidebar";
import BrandLogo from "./BrandLogo";
import "../styles/navbar.css";

const Navbar = ({ page = "home" }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const isLoginPage = page === "login" || location.pathname === "/login";
  const isRegisterPage = page === "register" || location.pathname === "/register";

  const { isAuthenticated } = useAuth();

  const handleSwitchAccount = async () => {
    setSidebarOpen(false);
    await logoutUser({ skipRedirect: true });
    navigate("/login?switch=true");
  };

  const handleLogoClick = () => {
    setSidebarOpen(false);
    if (location.pathname !== "/" && location.pathname !== "/home") {
      navigate("/");
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const scrollToSection = (id) => {
    setSidebarOpen(false);
    const executeScroll = () => {
      const element = document.getElementById(id);
      if (element) {
        const navbarHeightOffset = -74;
        const targetY =
          element.getBoundingClientRect().top +
          window.pageYOffset +
          navbarHeightOffset;
        window.scrollTo({ top: targetY, behavior: "smooth" });
      }
    };

    if (location.pathname !== "/" && location.pathname !== "/home") {
      navigate("/");
      setTimeout(executeScroll, 180);
    } else {
      executeScroll();
    }
  };

  const handleHomeClick = () => {
    setSidebarOpen(false);
    if (location.pathname === "/" || location.pathname === "/home") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      navigate("/");
    }
  };

  return (
    <>
      <header className="navbar">
        <div className="navbar-container">
          {/* Left: Brand Logo & Title */}
          <div
            className="navbar-brand"
            onClick={handleLogoClick}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleLogoClick();
              }
            }}
            aria-label="SubSense AI Home"
          >
            <BrandLogo variant="full" size="md" subtitle="Smart Subscription Management" />
          </div>

          {/* Center: Navigation Links (Home, Security, Features) */}
          <nav
            className="nav-links desktop-nav-links"
            aria-label="Main Navigation"
          >
            <button
              type="button"
              className={`nav-link-btn ${location.pathname === "/" || location.pathname === "/home" ? "active" : ""}`}
              onClick={handleHomeClick}
            >
              Home
            </button>

            <button
              type="button"
              className="nav-link-btn"
              onClick={() => scrollToSection("security")}
            >
              Security
            </button>

            <button
              type="button"
              className="nav-link-btn"
              onClick={() => scrollToSection("features")}
            >
              Features
            </button>
          </nav>

          {/* Right: Auth Action Buttons & Sidebar Toggle Button */}
          <div className="navbar-actions">
            <div className="auth-buttons">
              <button
                type="button"
                className="login-btn"
                onClick={() => navigate("/login")}
              >
                Login
              </button>
              <button
                type="button"
                className="register-btn"
                onClick={() => navigate("/register")}
              >
                Register
              </button>
            </div>

            {/* Sidebar Menu Toggle Button */}
            <button
              type="button"
              className="sidebar-toggle-btn"
              aria-label={sidebarOpen ? "Close navigation sidebar" : "Open navigation sidebar"}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen(true)}
              title="Open Navigation Menu"
            >
              <span className="sidebar-toggle-label">Menu</span>
            </button>
          </div>
        </div>
      </header>

      {/* Slide-out Sidebar Drawer with Home, Login, Register, Security, Features */}
      <LandingSidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        scrollToSection={scrollToSection}
        handleHomeClick={handleHomeClick}
        navigate={navigate}
        currentPath={location.pathname}
      />
    </>
  );
};

export default Navbar;
