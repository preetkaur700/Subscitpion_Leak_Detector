import {
FaLinkedin,
FaTwitter,
FaFacebook
} from "react-icons/fa";

export default function SocialIcons() {
  return (
    <div className="social-icons" aria-label="Social media">
      <span className="social-icon" role="img" aria-label="LinkedIn">
        <FaLinkedin aria-hidden="true" />
      </span>
      <span className="social-icon" role="img" aria-label="Twitter">
        <FaTwitter aria-hidden="true" />
      </span>
      <span className="social-icon" role="img" aria-label="Facebook">
        <FaFacebook aria-hidden="true" />
      </span>
    </div>
  );
}
