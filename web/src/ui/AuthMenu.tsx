import { useCallback, useEffect, useState } from "react";
import * as auth from "../api/auth";
import { ApiError } from "../api/client";
import { NotificationBell } from "../notifications/NotificationBell";
import { Link } from "../router";

/** The signed-in user (null when anonymous or when the server is unreachable), with sign-in/out actions. */
export function useAuth() {
  const [user, setUser] = useState<auth.User | null>(null);
  /** False until the first `/me` answered, so pages do not flash their anonymous state. */
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // Server down or 5xx from the dev proxy: stay anonymous, silently.
    auth.me().then(
      (u) => {
        if (cancelled) return;
        setUser(u);
        setReady(true);
      },
      () => !cancelled && setReady(true),
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const signOut = useCallback(async () => {
    try {
      await auth.logout();
    } catch {
      // The cookie may outlive a failed call; the next /me tells the truth.
    }
    setUser(null);
  }, []);
  return { user, ready, setUser, signOut };
}

export type Auth = ReturnType<typeof useAuth>;

export function AuthMenu({ user, onUser, onSignOut }: { user: auth.User | null; onUser: (u: auth.User) => void; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  if (user) {
    return (
      <div className="auth-menu">
        <NotificationBell />
        <span className="user-name" title={user.email}>
          {user.name}
        </span>
        <Link to="/settings/tokens" className="menu-link">
          API tokens
        </Link>
        <button onClick={onSignOut}>Sign out</button>
      </div>
    );
  }
  return (
    <div className="auth-menu">
      <button onClick={() => setOpen(true)}>Sign in</button>
      {open && (
        <AuthModal
          onClose={() => setOpen(false)}
          onUser={(u) => {
            onUser(u);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

type Mode = "login" | "signup";

export function AuthModal({ onClose, onUser }: { onClose: () => void; onUser: (u: auth.User) => void }) {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onUser(mode === "login" ? await auth.login(email, password) : await auth.signup(email, name, password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Cannot reach the server");
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Sign in" onSubmit={submit}>
        <div className="segmented tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "login"} className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>
            Sign in
          </button>
          <button type="button" role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "on" : ""} onClick={() => setMode("signup")}>
            Create account
          </button>
        </div>
        <label>
          Email
          <input type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode === "signup" && (
          <label>
            Name
            <input type="text" autoComplete="name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label>
          Password
          <input
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            required
            minLength={mode === "signup" ? 8 : undefined}
            maxLength={256}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </div>
      </form>
    </div>
  );
}
