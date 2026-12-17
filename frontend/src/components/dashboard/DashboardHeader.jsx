import NotificationBell from "./NotificationBell";

export default function DashboardHeader({ title, rightAction }) {
  return (
    <div className="dashboard-header">
      <div>
        <h1>{title}</h1>
      </div>
      <div className="dashboard-header-right">
        {rightAction}
        <NotificationBell />
      </div>
    </div>
  );
}
