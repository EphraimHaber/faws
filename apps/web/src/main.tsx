import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ThemeProvider } from "~/contexts/ThemeContext";
import { queryClient } from "~/lib/query-client";
import { router } from "~/router";
import { initSettings } from "~/stores/settings";

import "./index.css";

// Before the first render, and not in an effect: StrictMode double-mounts, and
// the request wants to be in flight while React is still building the tree.
initSettings();

// A file dropped where nothing takes it would otherwise be opened in place of
// the app, and every open terminal would go with it.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (event) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("missing #root element");

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <HotkeysProvider defaultOptions={{ hotkey: { preventDefault: true } }}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </HotkeysProvider>
    </QueryClientProvider>
  </StrictMode>,
);
