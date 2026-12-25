import { Alert, Button, Collapse, Stack } from "@mui/material";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../contexts/UserAuthContext";

const SessionExpiredBanner = () => {
  const { sessionExpired } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <Collapse in={sessionExpired}>
      <Alert
        severity="warning"
        sx={{ borderRadius: 0 }}
        action={
          <Stack direction="row" spacing={1}>
            <Button
              color="inherit"
              size="small"
              variant="outlined"
              onClick={() => window.open("/signin", "_blank")}
              sx={{ textTransform: "none", whiteSpace: "nowrap" }}
            >
              Sign In in New Tab
            </Button>
            <Button
              color="inherit"
              size="small"
              onClick={() => navigate("/signin", { state: { from: location } })}
              sx={{ textTransform: "none", whiteSpace: "nowrap" }}
            >
              Sign In Here
            </Button>
          </Stack>
        }
      >
        Your session expired. Your work is preserved—sign in again in a new tab to resume automatically without losing this page.
      </Alert>
    </Collapse>
  );
};

export default SessionExpiredBanner;
