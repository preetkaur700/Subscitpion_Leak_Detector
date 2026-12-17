import FeatureCard from "./FeatureCard";

import {
  FaCreditCard,
  FaEnvelope,
  FaFileInvoiceDollar,
  FaArrowTrendUp,
  FaLock,
  FaKey,
  FaPlay
} from "react-icons/fa6";

import "../styles/feature.css";

const Features = () => {

  return (

    <section
      id="features"
      className="features"
    >

      {/* =================================
          CARD 1
      ================================= */}

      <FeatureCard
        title={
          <>
            DETECT ALL
            <br />
            RECURRING PAYMENTS
          </>
        }
      >

        <div className="payment-icons">

          <FaFileInvoiceDollar />

          <FaCreditCard />

          <FaEnvelope />

        </div>

        <div className="payment-list">

          <p>Bank</p>

          <p>Cards</p>

          <p>Email</p>

        </div>

      </FeatureCard>


      {/* =================================
          CARD 2
      ================================= */}

      <FeatureCard
        title={
          <>
            IDENTIFY PRICE INCREASES
            <br />
            & UNUSED SERVICES
          </>
        }
      >

        <div className="graph-box">

          <FaArrowTrendUp
            className="graph-icon"
          />

          <span className="badge">
            Price Hiked
          </span>

        </div>

        <div className="extra-icons">

          <FaKey />

          <FaPlay />

          <FaLock />

        </div>

      </FeatureCard>


      {/* =================================
          CARD 3
      ================================= */}

      <FeatureCard
        title={
          <>
            GET YOUR PERSONAL
            <br />
            "LEAK SCORE"
          </>
        }
      >

        <div className="meter">

          <div className="meter-inner">

            <h1>
              85
            </h1>

            <span>
              /100
            </span>

          </div>

        </div>

        <div className="legend">

          <span />
          <span />
          <span />
          <span />

        </div>

      </FeatureCard>


      {/* =================================
          CARD 4
      ================================= */}

      <FeatureCard
        title={
          <>
            CONCRETE
            <br />
            ACTION PLAN
          </>
        }
      >

        <button
          className="action red"
        >
          CANCEL
        </button>

        <button
          className="action yellow"
        >
          DOWNGRADE
        </button>

        <button
          className="action blue"
        >
          RENEGOTIATE
        </button>

      </FeatureCard>

    </section>

  );
};

export default Features;
