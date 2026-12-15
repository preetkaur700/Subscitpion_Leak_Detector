import "../styles/feature.css";

const FeatureCard = ({
  title,
  children
}) => {

  return (

    <article className="feature-card">

      <h3>
        {title}
      </h3>

      <div className="feature-content">
        {children}
      </div>

    </article>

  );
};

export default FeatureCard;