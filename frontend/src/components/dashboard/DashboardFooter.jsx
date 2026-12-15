import { Link } from "react-router-dom";

export default function DashboardFooter() {
  return (
    <footer className="dashboard-footer">
      <p>
        © {new Date().getFullYear()} SubSense AI • Detect • Track • Save
      </p>
      <nav aria-label="Legal links">
        <Link to="/terms">Terms of Service</Link>
        <span aria-hidden="true"> · </span>
        <Link to="/privacy">Privacy Policy</Link>
      </nav>
    </footer>
  );
}
