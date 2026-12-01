"use client";

import { useCallback, useEffect, useState } from "react";
import { getDismissedCalendarEventIds, dismissCalendarEventId } from "@/lib/db";
import { getFirebaseAuth } from "@/lib/firebase";
import type { CalendarEvent, ProjectTask } from "@/types/scheduler";

interface UseCalendarInboxResult {
  pendingEvents: CalendarEvent[];
  isLoading: boolean;
  dismissEvent: (eventId: string) => Promise<void>;
  refetch: () => void;
}

/** `userId` is the signed-in Firebase uid; nothing is fetched until it is set. */
export function useCalendarInbox(tasks: ProjectTask[], userId: string): UseCalendarInboxResult {
  const [allEvents, setAllEvents] = useState<CalendarEvent[]>([]);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);

  const fetchEvents = useCallback(async () => {
    setIsLoading(true);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) return;
      const token = await user.getIdToken();
      const [eventsRes, dismissed] = await Promise.all([
        fetch("/api/calendar/events", { headers: { Authorization: `Bearer ${token}` } }).then(
          (r) => r.json() as Promise<{ ok: boolean; events: CalendarEvent[] }>,
        ),
        getDismissedCalendarEventIds(),
      ]);
      if (eventsRes.ok) {
        setAllEvents(eventsRes.events);
      }
      setDismissedIds(new Set(dismissed));
    } catch (err) {
      console.error("[useCalendarInbox] fetch error:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    void fetchEvents();
  }, [fetchEvents, userId]);

  const importedIds = new Set(tasks.map((t) => t.googleCalendarEventId).filter(Boolean) as string[]);

  const pendingEvents = allEvents.filter(
    (e) => !importedIds.has(e.id) && !dismissedIds.has(e.id),
  );

  const dismissEvent = useCallback(
    async (eventId: string) => {
      setDismissedIds((prev) => new Set([...prev, eventId]));
      await dismissCalendarEventId(eventId);
    },
    [],
  );

  const refetch = useCallback(() => {
    void fetchEvents();
  }, [fetchEvents]);

  return { pendingEvents, isLoading, dismissEvent, refetch };
}
