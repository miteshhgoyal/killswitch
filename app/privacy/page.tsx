import Link from "next/link";

export const metadata = {
  title: "Privacy Policy",
};

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-[#080B11] text-white flex flex-col">
      <header className="border-b border-white/[0.08] bg-[#080B11]/85 backdrop-blur-md px-6 py-4">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <Link href="/">
          </Link>
          <Link href="/" className="text-xs text-primary-bright hover:underline font-medium">
            Back to Home
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-4xl mx-auto px-6 py-12 prose prose-invert prose-sm">
        <h1 className="font-heading text-3xl font-bold tracking-tight text-white mb-6">
          Privacy Policy
        </h1>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          Last updated: November 2026. Simple Admin (&ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;us&rdquo;) is committed to protecting your personal information and your right to privacy.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">1. Information We Collect</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          When you register for our trading guidance programme, we collect your name, email address, telephone number, city, age range, occupation, and trading experience. We also collect anonymised technical data such as browser type, referring URL, and attribution parameters to measure ad performance.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">2. How We Use Your Information</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          We use your information solely to deliver session invites, provide educational materials via WhatsApp or email, respond to your queries, and coordinate live masterclass schedules. We do not sell or rent your personal data to third parties.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">3. Contact Us</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          If you have any questions regarding this Privacy Policy or wish to request deletion of your information, please contact us at support@onestockacademy.com.
        </p>
      </main>

      <footer className="border-t border-dividerDark bg-navBg py-6 text-center text-xs text-textMutedDark">
        <p>© {new Date().getFullYear()} Simple Admin. All rights reserved.</p>
      </footer>
    </div>
  );
}
