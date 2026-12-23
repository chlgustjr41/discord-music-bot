import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Toaster } from "sonner";
import { LandingPage } from "./components/LandingPage";
import { EntryScreen } from "./components/EntryScreen";
import { Dashboard } from "./components/Dashboard";
import { ActivateServer } from "./components/ActivateServer";
import { MyServers } from "./components/MyServers";
import { SetupGuide } from "./components/SetupGuide";
import { useIdleSignOut } from "./lib/idleSignOut";

function App() {
  // App-wide watchdog: signs out an unattended browser regardless of route.
  useIdleSignOut();

  return (
    <BrowserRouter>
      <Toaster
        position="bottom-right"
        theme="dark"
        expand
        gap={8}
        toastOptions={{
          style: {
            background: "#1a1c24",
            color: "var(--card-foreground)",
            border: "1px solid rgba(108, 99, 255, 0.45)",
            borderRadius: 8,
            fontFamily: "Barlow, system-ui, sans-serif",
            fontSize: 15,
            boxShadow: "0 12px 40px rgba(0,0,0,0.55)",
          },
        }}
      />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/app" element={<EntryScreen />} />
        <Route path="/dashboard/:sessionCode" element={<Dashboard />} />
        <Route path="/activate" element={<ActivateServer />} />
        <Route path="/me" element={<MyServers />} />
        <Route path="/guide" element={<SetupGuide />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
