import { useEffect, useState } from "react";
import { FaArrowLeft, FaChevronDown, FaHome, FaList } from "react-icons/fa";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import "../styles/legal.css";

export default function LegalPage({ title, subtitle, sections }) {
  const navigate = useNavigate();
  const [activeId, setActiveId] = useState(sections[0]?.id || "");
  const [tocOpen, setTocOpen] = useState(false);
  const hasSession = Boolean(localStorage.getItem("token"));

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting);
        if (visible.length) setActiveId(visible[0].target.id);
      },
      { rootMargin: "-25% 0px -65% 0px", threshold: 0 }
    );
    sections.forEach(({ id }) => {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [sections]);

  function goToSection(id) {
    document.getElementById(id)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
    setTocOpen(false);
  }

  return (
    <div className="legal-page">
      <Navbar page="legal" />
      <main className="legal-main">
        <section className="legal-hero" aria-labelledby="legal-title">
          <span className="legal-eyebrow">SUBSENSE AI · LEGAL</span>
          <h1 id="legal-title">{title}</h1>
          <p>{subtitle}</p>
          <time dateTime="2026-09-05">Last updated: September 5, 2026</time>
          <div className="legal-hero-actions">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="legal-back-button"
            >
              <FaArrowLeft />
              <span>Back</span>
            </button>
            <button
              type="button"
              onClick={() => navigate(hasSession ? "/dashboard" : "/")}
              className="legal-home-button"
            >
              <FaHome />
              <span>{hasSession ? "Go to dashboard" : "Back to home"}</span>
            </button>
          </div>
        </section>

        <div className="legal-layout">
          <aside className="legal-toc" aria-label="On this page">
            <button
              type="button"
              className="legal-toc-toggle"
              onClick={() => setTocOpen((open) => !open)}
              aria-expanded={tocOpen}
              aria-controls="legal-toc-links"
            >
              <span>
                <FaList /> On this page
              </span>
              <FaChevronDown
                className={tocOpen ? "legal-chevron-open" : ""}
              />
            </button>
            <nav
              id="legal-toc-links"
              className={
                tocOpen
                  ? "legal-toc-links legal-toc-links-open"
                  : "legal-toc-links"
              }
              aria-label={`${title} sections`}
            >
              {sections.map((section, index) => (
                <button
                  type="button"
                  key={section.id}
                  onClick={() => goToSection(section.id)}
                  className={activeId === section.id ? "active" : ""}
                >
                  {index + 1}. {section.heading}
                </button>
              ))}
            </nav>
          </aside>

          <article className="legal-document">
            {sections.map((section, index) => (
              <section
                key={section.id}
                id={section.id}
                className="legal-section"
                aria-labelledby={`${section.id}-heading`}
              >
                <span className="legal-section-number">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h2 id={`${section.id}-heading`}>{section.heading}</h2>
                {section.content}
              </section>
            ))}
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}
