import { NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.jsx';
import PlannerPage from './pages/PlannerPage.jsx';
import CheckoutPage from './pages/CheckoutPage.jsx';
import OrdersPage from './pages/OrdersPage.jsx';
import AdminPage from './pages/AdminPage.jsx';
import AdminHomePage from './pages/AdminHomePage.jsx';
import AdminPropertiesPage from './pages/AdminPropertiesPage.jsx';
import AdminCatalogPage from './pages/AdminCatalogPage.jsx';
import AdminOrdersPage from './pages/AdminOrdersPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import SceneViewerPage from './pages/SceneViewerPage.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import brandLogo from './assets/brand/logo.svg';

// Вход в админку — только по прямому адресу /admin (без ссылок в UI для обычных пользователей).
const nav = [
  { to: '/', label: 'Планировщик', end: true },
  { to: '/orders', label: 'Мои заказы' },
];

const ROLE_LABELS = {
  admin: 'администратор',
  manager: 'менеджер',
  customer: 'покупатель',
};

export default function App() {
  const { user, loading, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate('/');
  }

  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="brand">
          <img className="brand-mark-img" src={brandLogo} alt="" width="38" height="38" />
          <span>
            <strong>Верстакофф</strong>
            <small>3D-планировщик мебели</small>
          </span>
        </NavLink>
        <nav className="nav">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-tools">
          <ThemeToggle />
          {loading ? (
            <span className="muted small">проверка сессии…</span>
          ) : user ? (
            <div className="user-box">
              <span className="user-chip" title={user.email}>
                {user.name || user.email}
                <small>{ROLE_LABELS[user.role] || user.role}</small>
              </span>
              <button type="button" className="button button-ghost button-small" onClick={handleLogout}>
                Выйти
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <main className="main">
        <Routes>
          <Route path="/" element={<PlannerPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/scene/:token" element={<SceneViewerPage />} />
          <Route path="/admin" element={<AdminHomePage />} />
          <Route path="/admin/catalog" element={<AdminCatalogPage />} />
          <Route path="/admin/properties" element={<AdminPropertiesPage />} />
          <Route path="/admin/settings" element={<AdminPage />} />
          <Route path="/admin/orders" element={<AdminOrdersPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </div>
  );
}
