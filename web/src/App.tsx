import { useLayoutEffect } from "react";
import { useRealtimeConnection } from "./realtime/hooks";
import { useRoute } from "./router";
import { useAuth } from "./ui/AuthMenu";
import { useTheme } from "./ui/ThemeToggle";
import type { Env } from "./ui/env";
import { ExamplesPage } from "./pages/ExamplesPage";
import { HomePage } from "./pages/HomePage";
import { NotFoundPage, SharePage } from "./pages/SharePage";
import { ProjectPage } from "./pages/ProjectPage";
import { TokensPage } from "./pages/TokensPage";

export function App() {
  const route = useRoute();
  const auth = useAuth();
  const theme = useTheme();
  useRealtimeConnection(auth.user !== null);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme.effective;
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
