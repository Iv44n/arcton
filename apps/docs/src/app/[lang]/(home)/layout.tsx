import { HomeLayout } from "fumadocs-ui/layouts/home";
import { Footer } from "@/components/footer";
import { toLocale } from "@/lib/i18n";
import { baseOptions } from "@/lib/layout.shared";

export default async function Layout({
  params,
  children,
}: LayoutProps<"/[lang]">) {
  const { lang } = await params;
  const options = baseOptions(lang);

  return (
    <HomeLayout
      {...options}
      className="landing dark bg-fd-background text-fd-foreground"
      nav={{ ...options.nav, transparentMode: "top" }}
      themeSwitch={{ enabled: false }}
    >
      {children}
      <Footer locale={toLocale(lang)} />
    </HomeLayout>
  );
}
