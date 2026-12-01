export interface LandingContent {
  eyebrow: string;
  headlinePrefix: string;
  headlineHighlight: string;
  valueProposition: string;
  highlights: string[];
  trustBadge: {
    label: string;
    sublabel: string;
  };
  formCard: {
    badge: string;
    title: string;
    subtitle: string;
    submitText: string;
    successMessage: string;
    nextSteps: string[];
  };
  features: Array<{
    title: string;
    desc: string;
    icon: "TrendingUp" | "GraduationCap" | "Award" | "Users" | "Building2" | "Plane" | "Briefcase" | "ShieldCheck";
  }>;
}

export const LANDING_CONTENT: LandingContent = {
  eyebrow: "LIVE MASTERCLASS • INTERACTIVE WEBINAR",
  headlinePrefix: "Master High-Probability Trading With ",
  headlineHighlight: "Live Institutional Mentorship",
  valueProposition:
    "Join India's premier trading education programme. Learn structured price action, disciplined risk-reward management, and live chart execution directly from experienced market veterans from the comfort of your home.",
  highlights: [
    "Interactive live masterclass with real-time chart walkthroughs",
    "Complete roadmap from foundational analysis to advanced institutional setups",
    "Dedicated 30-minute interactive live Q&A with certified mentors",
  ],
  trustBadge: {
    label: "Verified Curriculum",
    sublabel: "Over 60,000+ Students Mentored",
  },
  formCard: {
    badge: "Priority Access",
    title: "Apply For Guidance",
    subtitle: "Complete the form below to receive your session invite and curriculum.",
    submitText: "Submit Application",
    successMessage:
      "Thank you for applying. A Simple Admin senior mentor will contact you shortly on WhatsApp with your programme schedule and access details.",
    nextSteps: [
      "Check your WhatsApp for an introductory message.",
      "Save our official contact number to ensure delivery.",
      "Sessions are conducted live via Zoom with live Q&A.",
    ],
  },
  features: [
    {
      title: "Practical Learning",
      desc: "Real-time chart execution, liquidity sweeps, and price action mechanics.",
      icon: "TrendingUp",
    },
    {
      title: "Beginner Friendly",
      desc: "Structured from zero to professional without unnecessary jargon.",
      icon: "GraduationCap",
    },
    {
      title: "Expert Mentors",
      desc: "Senior analysts with verifiable track records in derivatives & equities.",
      icon: "Award",
    },
    {
      title: "Community Access",
      desc: "Post-programme trader community for daily analysis & follow-ups.",
      icon: "Users",
    },
  ],
};

export function getLandingContent(): LandingContent {
  return LANDING_CONTENT;
}
