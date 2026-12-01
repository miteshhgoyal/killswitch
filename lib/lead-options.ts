export const OCCUPATION_OPTIONS = [
  "Student",
  "Salaried",
  "Self-employed",
  "Business owner",
  "Homemaker",
  "Other",
] as const;

export type Occupation = (typeof OCCUPATION_OPTIONS)[number];

export const TRADING_CAPITAL_OPTIONS = [
  "Below ₹10,000",
  "₹10,000 to ₹50,000",
  "₹50,000 to ₹2,00,000",
  "₹2,00,000 to ₹10,00,000",
  "Above ₹10,00,000",
] as const;

export type TradingCapital = (typeof TRADING_CAPITAL_OPTIONS)[number];

export const TRADING_EXPERIENCE_OPTIONS = [
  "Beginner",
  "Intermediate",
  "Above intermediate",
] as const;

export type TradingExperience = (typeof TRADING_EXPERIENCE_OPTIONS)[number];

export const LEAD_STATUS_OPTIONS = [
  "new",
  "contacted",
  "qualified",
  "converted",
  "lost",
] as const;

export type LeadStatus = (typeof LEAD_STATUS_OPTIONS)[number];

export const AGE_BUCKETS = [
  "16-20",
  "21-25",
  "26-30",
  "31-40",
  "41-50",
  "51+",
] as const;

export type AgeBucket = (typeof AGE_BUCKETS)[number];

export function getAgeBucket(age: number): AgeBucket {
  if (age <= 20) return "16-20";
  if (age <= 25) return "21-25";
  if (age <= 30) return "26-30";
  if (age <= 40) return "31-40";
  if (age <= 50) return "41-50";
  return "51+";
}
