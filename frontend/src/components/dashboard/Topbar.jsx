import { FaBell, FaSearch, FaSignOutAlt } from "react-icons/fa";
import { logoutUser } from "../../services/apiClient";

export default function Topbar({ search, setSearch, user }) {
  const email = user?.email || localStorage.getItem("email") || "User";
  const name = user?.name || email.split("@")[0];

  function logout() {
    logoutUser();
  }

  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="search-box">
          <FaSearch />
          <input
            type="text"
            placeholder="Search services, amounts, or dates..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      <div className="topbar-right">
        <button className="notification-btn">
          <FaBell />
        </button>

        <div className="profile-box">
          <div className="avatar">
            {user?.profile_picture ? (
              <img src={user.profile_picture} alt={`${name}'s profile`} referrerPolicy="no-referrer" />
            ) : email.charAt(0).toUpperCase()}
          </div>

          <span>{name}</span>
        </div>

        <button
          className="logout-btn"
          onClick={logout}
        >
          <FaSignOutAlt />
        </button>
      </div>
    </div>
  );
}
