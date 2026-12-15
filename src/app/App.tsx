import { Component, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { type PageKey, Shell } from './components/Shell';
import { applyTheme, startApp, state } from './lib/store';
import { Button } from './ui/primitives';
import { Calendar } from './views/Calendar';
import { Home } from './views/Home';
import { Inbox } from './views/Inbox';
import { Insights } from './views/Insights';
import { Profile } from './views/Profile';
import { Settings } from './views/Settings';
import { Tasks } from './views/Tasks';
import { Trash } from './views/Trash';

const VIEWS: Record<PageKey, () => ComponentChildren> = {
  home: Home,
  inbox: Inbox,
  calendar: Calendar,
  tasks: Tasks,
  insights: Insights,
  settings: Settings,
  profile: Profile,
  trash: Trash,
};

class ErrorBoundary extends Component<{ children: ComponentChildren }, { error: Error | null }> {
  state = { error: null as Error | null };
  componentDidCatch(error: Error) {
    this.setState({ error });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" class="mx-auto max-w-md py-24 text-center">
        <h1 class="text-xl font-semibold">Something went wrong</h1>
        <p class="mt-2 text-sm text-secondary">Reload the page. If it keeps happening, export your data from Settings → Data, then use Delete All Tasks there.</p>
        <Button class="mt-4" onClick={() => window.location.reload()}>
          Reload Page
        </Button>
      </div>
    );
  }
}

export default function App({ page }: { page: PageKey }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    // One request at most: the local copy shows at once and syncs in the background.
    startApp()
      .then((signedIn) => {
        if (!signedIn) {
          window.location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
          return;
        }
        applyTheme(state.value.settings.theme);
        setReady(true);
      })
      .catch((err: unknown) => setFailed(err instanceof Error ? err.message : 'Could not reach the server.'));
  }, []);
  if (failed) {
    return (
      <div role="alert" class="mx-auto max-w-md py-24 text-center">
        <h1 class="text-xl font-semibold">Can’t connect right now</h1>
        <p class="mt-2 text-sm text-secondary">{failed} Check your connection, then reload.</p>
        <Button class="mt-4" onClick={() => window.location.reload()}>
          Reload Page
        </Button>
      </div>
    );
  }
  if (!ready) return null;
  const View = VIEWS[page];
  return (
    <ErrorBoundary>
      <Shell page={page}>
        <View />
      </Shell>
    </ErrorBoundary>
  );
}
