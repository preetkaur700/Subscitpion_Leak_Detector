import { Link } from "react-router-dom";
import SocialIcons from "./SocialIcons";
import BrandLogo from "./BrandLogo";
import "../styles/footer.css";

export default function Footer() {
  return (
    <footer className="landing-footer">
      <div className="landing-footer-grid">
        <div className="landing-footer-brand">
          <div className="footer-logo">
            <BrandLogo variant="full" size="md" tagline={true} />
          </div>
          <p>
            AI-powered subscription intelligence. Automatically detect recurring
            bills, price increases, and unused subscriptions.
          </p>
        </div>

        <div className="landing-footer-col">
          <h3>Product</h3>
          <ul>
            <li>
              <a href="#home">Home</a>
            </li>
            <li>
              <a href="#features">Features</a>
            </li>
            <li>
              <a href="#security">Security</a>
            </li>
            <li>
              <Link to="/login">Sign In</Link>
            </li>
            <li>
              <Link to="/register">Create Account</Link>
            </li>
          </ul>
        </div>

        <div className="landing-footer-col">
          <h3>Legal</h3>
          <ul>
            <li>
              <Link to="/terms">Terms of Service</Link>
            </li>
            <li>
              <Link to="/privacy">Privacy Policy</Link>
            </li>
          </ul>
        </div>

        <div className="landing-footer-col">
          <h3>Support</h3>
          <p>
            <a href="mailto:support@subsense.ai">support@subsense.ai</a>
          </p>
          <p style={{ marginTop: "10px", fontSize: "12px", color: "#b8b0d0" }}>
            24/7 AI-assisted assistance
          </p>
        </div>

        <div className="landing-footer-col">
          <h3>Connect</h3>
          <SocialIcons />
        </div>
      </div>

      <div className="landing-footer-bottom">
        <div>© {new Date().getFullYear()} SubSense AI. All rights reserved.</div>
        <div>Bank-grade OAuth 2.0 • 100% Read-Only Security</div>
      </div>
    </footer>
  );
}