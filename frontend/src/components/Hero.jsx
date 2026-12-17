import { useNavigate } from "react-router-dom";
import "../styles/hero.css";

const Hero = () => {
  const navigate = useNavigate();

  return (
    <section className="hero">
      {/* =====================================
          SUBTLE BACKGROUND CIRCLES
      ====================================== */}
      <div className="hero-bg-shapes" aria-hidden="true">
        <span className="hero-bg-circle hero-bg-circle-1" />
        <span className="hero-bg-circle hero-bg-circle-2" />
        <span className="hero-bg-circle hero-bg-circle-3" />
      </div>

      {/* =====================================
          HERO CONTENT
      ====================================== */}
      <div className="hero-left">
        <h1>
          REGAIN CONTROL
          <br />
          OF YOUR
          <br />
          <span className="hero-highlight">SUBSCRIPTIONS</span>
        </h1>

        <p>
          Detect recurring payments, identify hidden price hikes, and let AI
          help you save money.
        </p>

        <div className="hero-buttons">
          <button
            type="button"
            className="primary"
            onClick={() => navigate("/register")}
            title="Create a new account"
          >
            Get Started
          </button>

          <button
            type="button"
            className="secondary"
            onClick={() => navigate("/login")}
            title="Log in to your account"
          >
            Sign In
          </button>
        </div>
      </div>

      {/* =====================================
          RIGHT-SIDE 3D FINTECH ILLUSTRATION
      ====================================== */}
      <div className="hero-illustration" aria-hidden="true">
        {/* Floating Notification Bell */}
        <div className="hero-float-tile hero-tile-bell">
          <svg viewBox="0 0 24 24" fill="none" className="tile-svg">
            <path
              d="M15 17H9M18 17V11C18 7.686 15.314 5 12 5C8.686 5 6 7.686 6 11V17L4.5 18.5H19.5L18 17Z"
              stroke="#7c3aed"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M10.5 20.5C10.9 21.1 11.4 21.5 12 21.5C12.6 21.5 13.1 21.1 13.5 20.5"
              stroke="#6d28d9"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
            <circle cx="17.5" cy="6.5" r="3" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.2" />
          </svg>
        </div>

        {/* Floating Calendar Tile */}
        <div className="hero-float-tile hero-tile-calendar">
          <svg viewBox="0 0 24 24" fill="none" className="tile-svg">
            <rect
              x="3.5"
              y="5.5"
              width="17"
              height="15"
              rx="3"
              fill="#faf5ff"
              stroke="#7c3aed"
              strokeWidth="1.8"
            />
            <path d="M3.5 10H20.5" stroke="#9333ea" strokeWidth="1.6" />
            <path
              d="M8 3.5V6.5M16 3.5V6.5"
              stroke="#6d28d9"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
            <circle cx="9" cy="14" r="1.4" fill="#c084fc" />
            <circle cx="15" cy="14" r="1.6" fill="#9333ea" />
            <circle cx="12" cy="17" r="1.4" fill="#f59e0b" />
          </svg>
        </div>

        {/* Main Floating Financial Analytics Card */}
        <div className="hero-3d-card">
          <div className="hero-card-topbar">
            <div className="hero-card-dots">
              <span />
              <span />
              <span />
            </div>
            <span className="hero-card-pill">+24.8% Saved</span>
          </div>

          <div className="hero-card-metric">
            <span className="metric-label">SUBSCRIPTION ANALYTICS</span>
            <strong className="metric-value">$184.50</strong>
          </div>

          {/* Upward-trending Purple Bar Chart + Arrow */}
          <div className="hero-bar-chart">
            <svg viewBox="0 0 220 115" fill="none" className="bar-chart-svg">
              <defs>
                <linearGradient id="barGradA" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#d8b4fe" />
                  <stop offset="100%" stopColor="#f3e9ff" />
                </linearGradient>
                <linearGradient id="barGradB" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#a855f7" />
                  <stop offset="100%" stopColor="#7c3aed" />
                </linearGradient>
                <linearGradient id="barGradC" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#9333ea" />
                  <stop offset="100%" stopColor="#6d28d9" />
                </linearGradient>
              </defs>

              {/* Soft grid lines */}
              <line x1="8" y1="28" x2="212" y2="28" stroke="#f3e9ff" strokeWidth="1" />
              <line x1="8" y1="58" x2="212" y2="58" stroke="#f3e9ff" strokeWidth="1" />
              <line x1="8" y1="88" x2="212" y2="88" stroke="#ede9fe" strokeWidth="1" />

              {/* Ascending bars */}
              <rect x="16" y="70" width="24" height="36" rx="6" fill="url(#barGradA)" />
              <rect x="54" y="58" width="24" height="48" rx="6" fill="url(#barGradA)" />
              <rect x="92" y="45" width="24" height="61" rx="6" fill="url(#barGradB)" />
              <rect x="130" y="30" width="24" height="76" rx="6" fill="url(#barGradB)" />
              <rect x="168" y="16" width="24" height="90" rx="6" fill="url(#barGradC)" />

              {/* Upward trend arrow */}
              <path
                d="M24 58 C66 48 112 36 184 10"
                stroke="#6d28d9"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M174 8 L186 9.5 L181 20"
                stroke="#6d28d9"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="185" cy="10" r="3.5" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.2" />
            </svg>
          </div>
        </div>

        {/* Small 3D Payment Card */}
        <div className="hero-mini-paycard">
          <div className="paycard-row">
            <span className="paycard-chip" />
            <span className="paycard-brand">AUTO-PAY</span>
          </div>
          <div className="paycard-digits">•••• •••• 4829</div>
        </div>

        {/* Golden Coins Stack */}
        <div className="hero-gold-coins">
          <svg viewBox="0 0 92 78" fill="none" className="coins-svg">
            <defs>
              <linearGradient id="goldCoinFace" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#fde68a" />
                <stop offset="55%" stopColor="#fbbf24" />
                <stop offset="100%" stopColor="#d97706" />
              </linearGradient>
              <linearGradient id="goldCoinEdge" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#b45309" />
                <stop offset="50%" stopColor="#f59e0b" />
                <stop offset="100%" stopColor="#92400e" />
              </linearGradient>
            </defs>

            {/* Back coin */}
            <ellipse cx="32" cy="58" rx="22" ry="8" fill="url(#goldCoinEdge)" />
            <ellipse cx="32" cy="53" rx="22" ry="8" fill="url(#goldCoinFace)" stroke="#fef3c7" strokeWidth="1" />

            {/* Middle coin */}
            <ellipse cx="34" cy="48" rx="22" ry="8" fill="url(#goldCoinEdge)" />
            <ellipse cx="34" cy="43" rx="22" ry="8" fill="url(#goldCoinFace)" stroke="#fef3c7" strokeWidth="1" />

            {/* Floating front coin */}
            <circle cx="64" cy="36" r="19" fill="url(#goldCoinEdge)" />
            <circle cx="62" cy="34" r="19" fill="url(#goldCoinFace)" stroke="#fef3c7" strokeWidth="1.4" />
            <circle cx="62" cy="34" r="14" stroke="#b45309" strokeOpacity="0.35" strokeWidth="1" />
            <text
              x="62"
              y="39.5"
              textAnchor="middle"
              fill="#78350f"
              fontSize="15"
              fontWeight="800"
              fontFamily="var(--font-family)"
            >
              $
            </text>
          </svg>
        </div>
      </div>

      {/* =====================================
          BOTTOM DECORATIVE WAVES
      ====================================== */}
      <div className="hero-waves" aria-hidden="true">
        <svg viewBox="0 0 1440 160" preserveAspectRatio="none">
          <defs>
            <linearGradient id="heroWaveBack" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#e8d5ff" stopOpacity="0.4" />
              <stop offset="50%" stopColor="#f3e9ff" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#e8d5ff" stopOpacity="0.4" />
            </linearGradient>
            <linearGradient id="heroWaveMid" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f3e9ff" stopOpacity="0.72" />
              <stop offset="50%" stopColor="#ede9fe" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#f3e9ff" stopOpacity="0.72" />
            </linearGradient>
          </defs>
          <path
            d="M0,64 C320,124 620,18 960,74 C1180,110 1330,86 1440,56 L1440,160 L0,160 Z"
            fill="url(#heroWaveBack)"
          />
          <path
            d="M0,98 C280,52 640,136 1020,84 C1220,56 1350,78 1440,96 L1440,160 L0,160 Z"
            fill="url(#heroWaveMid)"
          />
          <path
            d="M0,128 C360,96 720,152 1080,118 C1260,102 1370,112 1440,122 L1440,160 L0,160 Z"
            fill="#faf8ff"
          />
        </svg>
      </div>
    </section>
  );
};

export default Hero;
