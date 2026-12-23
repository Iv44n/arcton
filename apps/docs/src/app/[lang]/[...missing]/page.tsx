import { notFound } from "next/navigation";

// Any other path under a language, so it gets this site's 404 page.
export default function Missing() {
  notFound();
}
