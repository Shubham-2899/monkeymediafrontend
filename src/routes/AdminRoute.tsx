import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../contexts/UserAuthContext";
import { Box, CircularProgress } from "@mui/material";
import SessionExpiredBanner from "../components/SessionExpiredBanner";

const AdminRoute = () => {
  const { user, isAdmin, loading } = useAuth();
  const location = useLocation();

  // Show loading state until Firebase / cross-tab sync finishes checking auth status
  if (loading) {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          mt: 10,
        }}
      >
        <CircularProgress />
      </Box>
    );
  }

  if (!user) {
    return <Navigate to="/signin" state={{ from: location }} replace />;
  }

  // If the user is authenticated and not an admin, redirect to home
  if (!isAdmin) {
    return <Navigate to="/" replace />;
  }

  // If the user is authenticated and an admin, allow access to child routes
  return (
    <>
      <SessionExpiredBanner />
      <Outlet />
    </>
  );
};

export default AdminRoute;
