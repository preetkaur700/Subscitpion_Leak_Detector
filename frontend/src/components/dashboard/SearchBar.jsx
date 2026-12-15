import { FaSearch } from "react-icons/fa";

export default function SearchBar({
  search,

  setSearch,
}) {
  return (
    <div className="search-box">
      <FaSearch />

      <input
        placeholder="Search Service"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
    </div>
  );
}
