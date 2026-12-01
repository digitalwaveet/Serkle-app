import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/contexts/ThemeContext";
import SettingsModal from "@/components/SettingsModal";
import { ReportDialog } from "@/components/ReportDialog";
import "@/index.css";
const queryClient = new QueryClient();
function Fixture() {
  const [open, setOpen] = useState(true);
  const [reportOpen, setReportOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  return (
    <>
      <button ref={trigger} onClick={() => setOpen(true)}>
        Open settings
      </button>
      <button onClick={() => setReportOpen(true)}>Open post report</button>
      <p data-testid="settings-path">{location.pathname}</p>
      <SettingsModal
        isOpen={open}
        onClose={() => setOpen(false)}
        returnFocusRef={trigger}
      />
      <ReportDialog
        isOpen={reportOpen}
        onClose={() => setReportOpen(false)}
        postId="20000000-0000-4000-8000-000000000001"
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}><Fixture /></QueryClientProvider>
    </ThemeProvider>
  </BrowserRouter>,
);
