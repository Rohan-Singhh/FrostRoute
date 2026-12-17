import { useEffect, useState } from "react";

/**
 * The app's screens, kept in the URL hash so the back button, a refresh and
 * a shared link all land on the same screen. Static hosting needs no
 * rewrite rules for hash routes.
 */
export type Route = "overview" | "scenario" | "live" | "plans" | "decisions";

const ROUTES: Route[] = ["overview", "scenario", "live", "plans", "decisions"];

export function routeFrom(hash: string): Route {
  const name = hash.replace(/^#\/?/, "").split(/[/?]/)[0] ?? "";
  return (ROUTES as string[]).includes(name) ? (name as Route) : "overview";
}

export const hrefFor = (route: Route) =>
  route === "overview" ? "#/" : `#/${route}`;

const ROUTE_EVENT = "frostroute:route";

/**
 * Moves to a screen. The new route is announced at once, not on the later
 * hashchange, so it lands in the same render as the state change that caused
 * it (an approval, say) and the screen guards never see the old route with
 * the new state.
 */
export function go(route: Route) {
  if (routeFrom(window.location.hash) !== route) {
    window.location.hash = hrefFor(route);
    window.dispatchEvent(new Event(ROUTE_EVENT));
  }
  window.scrollTo({ top: 0 });
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => routeFrom(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(routeFrom(window.location.hash));
    window.addEventListener("hashchange", on);
    window.addEventListener(ROUTE_EVENT, on);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener(ROUTE_EVENT, on);
    };
  }, []);
  return route;
}
