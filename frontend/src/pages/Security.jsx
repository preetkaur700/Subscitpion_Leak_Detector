import {
  FaLock,
  FaShieldHalved,
  FaKey,
  FaMobileScreenButton,
  FaTriangleExclamation,
} from "react-icons/fa6";

import "./../styles/security.css";

const Security = () => {
  const securityFeatures = [
    {
      icon: <FaLock />,
      title: "AES-256 BANK-LEVEL",
      subtitle: "ENCRYPTION",
      type: "gold",
    },
    {
      icon: <FaShieldHalved />,
      title: "SOC 2 TYPE II",
      subtitle: "COMPLIANCE",
      type: "blue",
    },
    {
      icon: <FaKey />,
      title: "ZERO-KNOWLEDGE",
      subtitle: "DATA ARCHITECTURE",
      type: "gold",
    },
    {
      icon: <FaMobileScreenButton />,
      title: "MULTI-FACTOR",
      subtitle: "AUTHENTICATION",
      type: "cyan",
    },
    {
      icon: <FaTriangleExclamation />,
      title: "REAL-TIME THREAT",
      subtitle: "MONITORING",
      type: "yellow",
    },
  ];

  return (
    <section className="security-page">
      {/* Background glow */}
      <div className="security-glow security-glow-one"></div>
      <div className="security-glow security-glow-two"></div>

      {/* Header */}
      <div className="security-heading">
        <span>SECURITY</span>

        <h1>
          UNCOMPROMISING
          <br />
          SUBSCRIPTION SECURITY.
        </h1>
      </div>

      {/* Features */}
      <div className="security-features">
        {securityFeatures.map((feature, index) => (
          <div
            className={`security-item security-item-${index + 1}`}
            key={index}
          >
            <div className={`security-icon ${feature.type}`}>
              {feature.icon}
            </div>

            <div className="security-text">
              <h3>{feature.title}</h3>
              <h3>{feature.subtitle}</h3>
            </div>
          </div>
        ))}
      </div>

      {/* Wave */}
      <div className="security-wave">
        <svg
          viewBox="0 0 1600 250"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0 130 C150 40, 260 210, 430 105 S700 30, 850 145 S1100 220, 1250 105 S1450 50, 1600 120"
          />

          <path
            d="M0 155 C150 65, 260 230, 430 130 S700 60, 850 170 S1100 235, 1250 130 S1450 75, 1600 145"
          />
        </svg>
      </div>
    </section>
  );
};

export default Security;