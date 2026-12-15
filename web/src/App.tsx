import { Suspense, lazy, useLayoutEffect } from "react";
import { useRealtimeConnection } from "./realtime/hooks";
import { useRoute } from "./router";
import { useAuth } from "./ui/AuthMenu";
import { TooltipProvider } from "@/components/ui/tooltip";
const Toaster = lazy(() => import("@/components/ui/sonner").then((m) => ({ default: m.Toaster })));
import { useTheme } from "./ui/ThemeToggle";
import type { Env } from "./ui/env";
import { ExamplesPage } from "./pages/ExamplesPage";
import { HomePage } from "./pages/HomePage";
import { NotFoundPage, SharePage } from "./pages/SharePage";
import { ProjectPage } from "./pages/ProjectPage";
import { TokensPage } from "./pages/TokensPage";

export function App() {
  const theme = useTheme();
  return (
    <TooltipProvider delayDuration={300}>
      <Routes theme={theme} />
      <Suspense fallback={null}>
        <Toaster theme={theme.effective} position="bottom-right" closeButton />
      </Suspense>
    </TooltipProvider>
  );
}

function Routes({ theme }: { theme: ReturnType<typeof useTheme> }) {
  const route = useRoute();
  const auth = useAuth();
  useRealtimeConnection(auth.user !== null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme.effective;
    root.classList.toggle("dark", theme.effective === "dark");
  }, [theme.effective]);
  const env: Env = { auth, theme };
  switch (route.name) {
    case "home":
      return <HomePage env={env} />;
    case "examples":
      return <ExamplesPage env={env} />;
    case "tokens":
      return <TokensPage env={env} />;
    case "project":
      return <ProjectPage projectId={route.projectId} fileId={route.fileId} revision={null} env={env} />;
    case "revision":
      return (
        <ProjectPage
          projectId={route.projectId}
          fileId={null}
          revision={{ number: route.number, path: route.path }}
          env={env}
        />
      );
    case "proposal":
      return (
        <ProjectPage
          projectId={route.projectId}
          fileId={null}
          revision={null}
          proposal={{ number: route.number, path: route.path }}
          env={env}
        />
      );
    case "share":
      return <SharePage token={route.token} env={env} />;
    case "notFound":
      return <NotFoundPage env={env} />;
  }
}
