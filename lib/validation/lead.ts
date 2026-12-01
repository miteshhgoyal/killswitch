import { z } from "zod";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import {
  OCCUPATION_OPTIONS,
  TRADING_CAPITAL_OPTIONS,
  TRADING_EXPERIENCE_OPTIONS,
} from "../lead-options";

/**
 * Normalizes and validates a phone number to E.164 format.
 * Returns null if invalid.
 */
export function normalizePhone(rawPhone: string, dialCode = "+91"): string | null {
  if (!rawPhone || typeof rawPhone !== "string") return null;

  const cleaned = rawPhone.trim().replace(/[^\d+]/g, "");
  const code = dialCode.startsWith("+") ? dialCode : `+${dialCode}`;

  // If dialCode is India (+91)
  if (code === "+91") {
    let national = cleaned;
    if (national.startsWith("+91")) national = national.slice(3);
    else if (national.startsWith("91") && national.length === 12) national = national.slice(2);
    else if (national.startsWith("0")) national = national.slice(1);

    if (/^[6-9]\d{9}$/.test(national)) {
      return `+91${national}`;
    }
    return null;
  }

  // Other countries: combine dial code + cleaned national number
  let full = cleaned;
  if (!full.startsWith("+")) {
    full = `${code}${cleaned.replace(/^0+/, "")}`;
  }

  const parsed = parsePhoneNumberFromString(full);
  if (parsed && parsed.isValid()) {
    return parsed.format("E.164");
  }

  // Fallback for valid lengths (7-15 digits E.164 standard)
  const digits = full.replace(/\D/g, "");
  if (digits.length >= 7 && digits.length <= 15) {
    return `+${digits}`;
  }

  return null;
}

export const LeadFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, { message: "Name must be at least 2 characters" })
      .max(80, { message: "Name must not exceed 80 characters" }),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email({ message: "Please enter a valid email address" })
      .max(254, { message: "Email is too long" }),
    phone: z.string().trim().min(6, { message: "Please enter a valid phone number" }),
    countryCode: z.string().trim().default("+91"),
    age: z.coerce
      .number({ message: "Please enter your age as a number" })
      .int({ message: "Age must be a whole number" })
      .min(16, { message: "Minimum age requirement is 16" })
      .max(80, { message: "Maximum age is 80" }),
    city: z
      .string()
      .trim()
      .min(2, { message: "City must be at least 2 characters" })
      .max(60, { message: "City must not exceed 60 characters" }),
    occupation: z.enum(OCCUPATION_OPTIONS, {
      message: "Please select your occupation",
    }),
    tradingCapital: z.enum(TRADING_CAPITAL_OPTIONS, {
      message: "Please select your trading capital",
    }),
    tradingExperience: z.enum(TRADING_EXPERIENCE_OPTIONS, {
      message: "Please select your trading experience level",
    }),
    consent: z.literal(true, {
      message: "You must agree to be contacted by Simple Admin",
    }),

    // Honeypot field (bots fill it; must be empty)
    website: z.string().optional(),

    // Attribution and tracking
    utm_source: z.string().optional(),
    utm_medium: z.string().optional(),
    utm_campaign: z.string().optional(),
    utm_content: z.string().optional(),
    utm_term: z.string().optional(),
    referrer: z.string().optional(),
    landingUrl: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const e164 = normalizePhone(data.phone, data.countryCode);
    if (!e164) {
      if (data.countryCode === "+91") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9",
          path: ["phone"],
        });
      } else {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Please enter a valid phone number with dial code",
          path: ["phone"],
        });
      }
    }
  });

export type LeadInputData = z.infer<typeof LeadFormSchema>;
