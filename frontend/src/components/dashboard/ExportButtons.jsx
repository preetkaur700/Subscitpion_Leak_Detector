import { useEffect, useRef, useState } from "react";
import { LuChevronDown, LuDownload } from "react-icons/lu";
import { exportCSV } from "../../utils/exportCSV";
import { exportPDF } from "../../utils/exportPDF";

export default function ExportButtons({ payments }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const handleOutsideClick = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function handleExport(type) {
    setOpen(false);
    if (type === "csv") {
      exportCSV(payments);
    } else {
      exportPDF(payments);
    }
  }

  return (
    <div className="export-dropdown" ref={wrapRef}>
      <button
        type="button"
        className="export-dropdown-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!payments?.length}
      >
        <LuDownload aria-hidden="true" />
        <span>Export</span>
        <LuChevronDown
          aria-hidden="true"
          className={`export-dropdown-chevron ${open ? "is-open" : ""}`}
        />
      </button>

      {open && (
        <div className="export-dropdown-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => handleExport("csv")}
          >
            Export CSV
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleExport("pdf")}
          >
            Export PDF
          </button>
        </div>
      )}
    </div>
  );
}
