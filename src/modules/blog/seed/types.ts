export type BlogCategory = "Tournaments" | "Rankings" | "Guides" | "Tips & tactics" | "Organizers" | "Community";

export interface BlogPost {
  slug: string;
  title: string;
  /** Meta description: under ~160 characters, includes the main keyword. */
  description: string;
  /** Main keyword first. */
  keywords: string[];
  category: BlogCategory;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /**
   * Body in a small markdown subset: "## " and "### " headings, "- " and "1. " lists,
   * "> " callouts, **bold** and [links](/path). Blocks are separated by blank lines.
   */
  body: string;
  faq?: { q: string; a: string }[];
}
