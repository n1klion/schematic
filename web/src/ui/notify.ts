// Toasts. The toast library is loaded on first use (and its container on startup, off the critical path), so it stays
// out of the main bundle.

interface Notice {
  title: string;
  description?: string;
}

export async function warn({ title, description }: Notice): Promise<void> {
  const { toast } = await import("sonner");
  toast.warning(title, { description });
}

export async function fail({ title, description }: Notice): Promise<void> {
  const { toast } = await import("sonner");
  toast.error(title, { description });
}
