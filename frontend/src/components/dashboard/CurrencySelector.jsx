import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import {
  FaGlobe,
  FaChevronDown,
  FaCheck,
  FaPlus,
  FaTrash,
  FaSearch,
  FaSpinner,
  FaExclamationCircle,
} from "react-icons/fa";
import { useCurrency } from "../../context/CurrencyContext";
import { normalizeCurrency } from "../../utils/currency";
import AddCurrencyModal from "./AddCurrencyModal";
import "../../styles/currencySelector.css";

export default function CurrencySelector({
  currentCurrency,
  onCurrencyChange,
  className = "",
}) {
  const {
    baseCurrency,
    changeCurrency,
    currencies,
    ratesLoading,
    ratesMetadata,
    removeCurrency,
  } = useCurrency();

  const [isOpen, setIsOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [dropdownAlign, setDropdownAlign] = useState("right");
  const [dropdownStyle, setDropdownStyle] = useState({});
  const [deletingId, setDeletingId] = useState(null);

  const containerRef = useRef(null);
  const searchInputRef = useRef(null);

  // Synchronize with currentCurrency if passed externally
  const activeCode = normalizeCurrency(currentCurrency || baseCurrency);

  // Find active currency metadata
  const activeCurrency = useMemo(() => {
    const all = [
      ...(currencies.default_currencies || []),
      ...(currencies.custom_currencies || []),
    ];
    const match = all.find((c) => normalizeCurrency(c.code) === activeCode);
    if (match) return match;
    return {
      code: activeCode,
      symbol: activeCode,
      name: activeCode,
    };
  }, [activeCode, currencies]);

  // Filter currencies based on search
  const filteredDefault = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = currencies.default_currencies || [];
    if (!q) return list;
    return list.filter(
      (c) =>
        c.code.toLowerCase().includes(q) ||
        (c.name && c.name.toLowerCase().includes(q))
    );
  }, [currencies.default_currencies, searchQuery]);

  const filteredCustom = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = currencies.custom_currencies || [];
    if (!q) return list;
    return list.filter(
      (c) =>
        c.code.toLowerCase().includes(q) ||
        (c.name && c.name.toLowerCase().includes(q))
    );
  }, [currencies.custom_currencies, searchQuery]);

  // Dynamic dropdown positioning to guarantee it never overflows any screen edge
  const updatePosition = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // Close if button is scrolled completely off-screen
    if (rect.bottom < 0 || rect.top > viewportHeight) {
      setIsOpen(false);
      return;
    }

    // Dropdown width: 290px default, capped to viewport width minus 24px margin
    const targetWidth = Math.min(310, Math.max(240, viewportWidth - 24));

    // Determine horizontal position
    let left;
    if (rect.left + targetWidth <= viewportWidth - 12) {
      left = rect.left;
      setDropdownAlign("left");
    } else if (rect.right - targetWidth >= 12) {
      left = rect.right - targetWidth;
      setDropdownAlign("right");
    } else {
      left = Math.max(12, Math.min(rect.left, viewportWidth - targetWidth - 12));
      setDropdownAlign("center");
    }

    // Determine vertical position
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    let top;
    let maxHeight;

    if (spaceBelow < 280 && spaceAbove > spaceBelow) {
      maxHeight = Math.min(420, spaceAbove - 20);
      top = Math.max(12, rect.top - maxHeight - 8);
    } else {
      maxHeight = Math.min(420, spaceBelow - 16);
      top = rect.bottom + 8;
    }

    setDropdownStyle({
      position: "fixed",
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      width: `${Math.round(targetWidth)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      zIndex: 99999,
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    // Auto focus search input when opened
    const focusTimer = setTimeout(() => {
      if (searchInputRef.current) {
        searchInputRef.current.focus();
      }
    }, 50);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [isOpen, updatePosition]);

  // Close on outside click or Escape
  useEffect(() => {
    function handleClickOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
        setSearchQuery("");
      }
    }
    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setIsOpen(false);
        setSearchQuery("");
      }
    }

    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("touchstart", handleClickOutside, { passive: true });
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  // Handle currency selection
  async function handleSelect(code) {
    const normalized = normalizeCurrency(code);
    setIsOpen(false);
    setSearchQuery("");

    if (normalized === activeCode) return;

    // Immediately trigger change via context (updates state + storage + rates asynchronously)
    await changeCurrency(normalized);

    // Call prop callback if provided
    if (onCurrencyChange) {
      onCurrencyChange(normalized);
    }
  }

  // Handle custom currency deletion
  async function handleDeleteCustomCurrency(e, curr) {
    e.stopPropagation();
    if (!window.confirm(`Are you sure you want to remove custom currency "${curr.code}"?`)) {
      return;
    }

    setDeletingId(curr.id);
    try {
      await removeCurrency(curr.id);
    } catch (err) {
      console.error("Failed to delete currency:", err);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <>
      <div className={`fx-currency-selector-container ${className}`} ref={containerRef}>
        <button
          type="button"
          className={`fx-currency-selector-btn ${isOpen ? "active" : ""}`}
          onClick={() => {
            setIsOpen((prev) => {
              if (prev) setSearchQuery("");
              return !prev;
            });
          }}
          title={`Base Currency: ${activeCurrency.name} (${activeCurrency.code})`}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
        >
          <FaGlobe className="fx-globe-icon" />
          <span className="fx-symbol">{activeCurrency.symbol || activeCurrency.code}</span>
          <span className="fx-code">{activeCurrency.code}</span>
          {ratesLoading ? (
            <FaSpinner className="fx-spinner-icon fx-spin" />
          ) : (
            <FaChevronDown className={`fx-chevron ${isOpen ? "open" : ""}`} />
          )}
        </button>

        {isOpen && (
          <div
            className={`fx-currency-dropdown align-${dropdownAlign}`}
            style={dropdownStyle}
            role="listbox"
          >
            {/* Header */}
            <div className="fx-dropdown-header">
              <div className="fx-header-info">
                <span>Select Base Currency</span>
                <small>Live FX &amp; Custom Units</small>
              </div>
            </div>

            {/* Search Box */}
            <div className="fx-dropdown-search-wrap">
              <FaSearch className="fx-search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search currencies..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="fx-dropdown-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="fx-search-clear"
                >
                  &times;
                </button>
              )}
            </div>

            {/* List options */}
            <div className="fx-options-list">
              {/* Custom Currencies Section */}
              {filteredCustom.length > 0 && (
                <div className="fx-section-group">
                  <div className="fx-section-title">Custom & Added Currencies</div>
                  {filteredCustom.map((curr) => {
                    const isSelected = curr.code === activeCode;
                    return (
                      <div
                        key={curr.code}
                        role="option"
                        aria-selected={isSelected}
                        className={`fx-option-item ${isSelected ? "selected" : ""}`}
                        onClick={() => handleSelect(curr.code)}
                      >
                        <div className="fx-option-left">
                          <span className="fx-option-symbol">{curr.symbol}</span>
                          <div className="fx-option-details">
                            <div className="fx-option-code-row">
                              <span className="fx-option-code">{curr.code}</span>
                              {curr.is_custom ? (
                                <span className="fx-tag fx-tag-custom">Custom</span>
                              ) : curr.provider_supported ? (
                                <span className="fx-tag fx-tag-live">Live</span>
                              ) : (
                                <span className="fx-tag fx-tag-manual">Manual</span>
                              )}
                            </div>
                            <span className="fx-option-name">{curr.name}</span>
                          </div>
                        </div>

                        <div className="fx-option-actions">
                          {isSelected && <FaCheck className="fx-check-icon" />}
                          <button
                            type="button"
                            className="fx-delete-curr-btn"
                            title={`Delete ${curr.code}`}
                            onClick={(e) => handleDeleteCustomCurrency(e, curr)}
                            disabled={deletingId === curr.id}
                          >
                            <FaTrash size={11} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Standard Currencies Section */}
              {filteredDefault.length > 0 && (
                <div className="fx-section-group">
                  <div className="fx-section-title">Standard Currencies</div>
                  {filteredDefault.map((curr) => {
                    const isSelected = curr.code === activeCode;
                    return (
                      <button
                        key={curr.code}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`fx-option-item ${isSelected ? "selected" : ""}`}
                        onClick={() => handleSelect(curr.code)}
                      >
                        <div className="fx-option-left">
                          <span className="fx-option-symbol">{curr.symbol}</span>
                          <div className="fx-option-details">
                            <span className="fx-option-code">{curr.code}</span>
                            <span className="fx-option-name">{curr.name}</span>
                          </div>
                        </div>
                        {isSelected && <FaCheck className="fx-check-icon" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {filteredDefault.length === 0 && filteredCustom.length === 0 && (
                <div className="fx-no-results">
                  <p>No currencies found for "{searchQuery}".</p>
                  <button
                    type="button"
                    className="fx-add-prompt-btn"
                    onClick={() => {
                      setIsOpen(false);
                      setIsAddModalOpen(true);
                    }}
                  >
                    <FaPlus /> Add "{searchQuery.toUpperCase()}"
                  </button>
                </div>
              )}
            </div>

            {/* Dropdown Footer */}
            <div className="fx-dropdown-footer">
              <button
                type="button"
                className="fx-footer-add-btn"
                onClick={() => {
                  setIsOpen(false);
                  setSearchQuery("");
                  setIsAddModalOpen(true);
                }}
              >
                <FaPlus size={11} /> Add Custom Currency
              </button>
              {ratesMetadata?.is_stale && (
                <div className="fx-stale-footer-notice" title={ratesMetadata.stale_warning || "Using cached exchange rates"}>
                  <FaExclamationCircle size={10} /> Cached rates
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Add Currency Modal */}
      <AddCurrencyModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdded={(newCode) => {
          changeCurrency(newCode);
        }}
      />
    </>
  );
}
