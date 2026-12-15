import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import * as auth from "../api/auth";
import { ApiError } from "../api/client";
import { NotificationBell } from "../notifications/NotificationBell";
import { Link } from "../router";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChevronDown } from "lucide-react";
import { ErrorText, Field, Modal, ModalActions } from "./Modal";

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
      <div className="flex items-center gap-2">
        <NotificationBell />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" title={user.email}>
              {user.name}
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/settings/tokens">API tokens</Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSignOut}>Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" onClick={() => setOpen(true)}>
        Sign in
      </Button>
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

  const submit = async (e: FormEvent<HTMLFormElement>) => {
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
    <Modal title="Sign in" onClose={onClose} onSubmit={submit}>
      <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
        <TabsList className="w-full">
          <TabsTrigger value="login">Sign in</TabsTrigger>
          <TabsTrigger value="signup">Create account</TabsTrigger>
        </TabsList>
      </Tabs>
      <Field label="Email">
        <Input type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      {mode === "signup" && (
        <Field label="Name">
          <Input type="text" autoComplete="name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      <Field label="Password">
        <Input
          type="password"
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          required
          minLength={mode === "signup" ? 8 : undefined}
          maxLength={256}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {mode === "login" ? "Sign in" : "Create account"}
        </Button>
      </ModalActions>
    </Modal>
  );
}
