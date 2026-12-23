"use client";

import { useEffect, useState } from "react";

/**
 * Moves focus to an element by id after the next render: for returning focus to the control that opened an
 * editor or a fix once it closes (the control is mounted again only by that render).
 */
export function useFocusLater(): (id: string) => void {
  // A new object per request, so asking for the same id twice still focuses it again.
  const [request, setRequest] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (request) document.getElementById(request.id)?.focus();
  }, [request]);
  return (id: string) => setRequest({ id });
}
