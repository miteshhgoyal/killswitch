import Link from "next/link";

export const metadata = {
  title: "Terms & Conditions",
};

export default function TermsPage() {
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
          Terms &amp; Conditions
        </h1>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          Please read these Terms and Conditions carefully before participating in our educational programmes or masterclasses conducted by Simple Admin.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">1. Educational Disclaimer</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          All content, masterclasses, and guidance provided by Simple Admin are strictly for educational and informational purposes only. We do not provide financial, investment, or trading advice, nor do we manage funds or guarantee returns. Trading financial markets carries substantial risk of capital loss.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">2. Programme Access &amp; Attendance</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          Registration and participation in our sessions is subject to seat confirmation. Access to programme meeting links and materials is provided on a first-come, first-served basis subject to cohort capacity.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">3. Intellectual Property</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          All course materials, presentation slides, chart diagrams, and proprietary frameworks remain the exclusive intellectual property of Simple Admin. Unauthorised recording, distribution, or reproduction is strictly prohibited.
        </p>

        <h2 className="text-lg font-bold text-white mt-6 mb-2">4. Governing Law</h2>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          These Terms and Conditions shall be governed by and construed in accordance with the laws of India. Any disputes arising shall be subject to the exclusive jurisdiction of the competent courts.
        </p>
      </main>

      <footer className="border-t border-dividerDark bg-navBg py-6 text-center text-xs text-textMutedDark">
        <p>© {new Date().getFullYear()} Simple Admin. All rights reserved.</p>
      </footer>
    </div>
  );
}
