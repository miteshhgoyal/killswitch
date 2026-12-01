import {
  LEAD_STATUS_OPTIONS,
  OCCUPATION_OPTIONS,
  TRADING_CAPITAL_OPTIONS,
  TRADING_EXPERIENCE_OPTIONS,
  type LeadStatus,
  type Occupation,
  type TradingCapital,
  type TradingExperience,
} from "./lead-options";

export interface LeadFilterParams {
  q?: string;
  status?: string | string[];
  occupation?: string | string[];
  tradingCapital?: string | string[];
  tradingExperience?: string | string[];
  ageMin?: number | string;
  ageMax?: number | string;
  city?: string;
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
}

/**
 * Escapes regex special characters to prevent ReDoS and regex injection.
 */
export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Parses a date string (YYYY-MM-DD) into UTC Date corresponding to IST (UTC+05:30) start of day.
 */
function istStartOfDay(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  return new Date(utcDate.getTime() - (5 * 60 + 30) * 60 * 1000);
}

/**
 * Parses a date string (YYYY-MM-DD) into UTC Date corresponding to IST (UTC+05:30) end of day.
 */
function istEndOfDay(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  return new Date(utcDate.getTime() - (5 * 60 + 30) * 60 * 1000);
}

function toArray(val: string | string[] | undefined): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
  return val.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Builds a secure, parameterised MongoDB filter query from lead filter parameters.
 * Reused identically by leads list, CSV/Excel export, and analytics stats.
 */
export function buildLeadFilterQuery(params: LeadFilterParams): Record<string, any> {
  const query: Record<string, any> = {};

  // 1. Text Search across name, phone, email, city (regex escaped)
  if (params.q && typeof params.q === "string" && params.q.trim()) {
    const escaped = escapeRegex(params.q.trim());
    query.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { phone: { $regex: escaped, $options: "i" } },
      { email: { $regex: escaped, $options: "i" } },
      { city: { $regex: escaped, $options: "i" } },
    ];
  }

  // 2. Status filter
  const statuses = toArray(params.status).filter((s): s is LeadStatus =>
    (LEAD_STATUS_OPTIONS as readonly string[]).includes(s)
  );
  if (statuses.length === 1) query.status = statuses[0];
  else if (statuses.length > 1) query.status = { $in: statuses };

  // 3. Occupation filter
  const occupations = toArray(params.occupation).filter((o): o is Occupation =>
    (OCCUPATION_OPTIONS as readonly string[]).includes(o)
  );
  if (occupations.length === 1) query.occupation = occupations[0];
  else if (occupations.length > 1) query.occupation = { $in: occupations };

  // 4. Trading Capital filter
  const capitals = toArray(params.tradingCapital).filter((c): c is TradingCapital =>
    (TRADING_CAPITAL_OPTIONS as readonly string[]).includes(c)
  );
  if (capitals.length === 1) query.tradingCapital = capitals[0];
  else if (capitals.length > 1) query.tradingCapital = { $in: capitals };

  // 5. Trading Experience filter
  const experiences = toArray(params.tradingExperience).filter((e): e is TradingExperience =>
    (TRADING_EXPERIENCE_OPTIONS as readonly string[]).includes(e)
  );
  if (experiences.length === 1) query.tradingExperience = experiences[0];
  else if (experiences.length > 1) query.tradingExperience = { $in: experiences };

  // 6. Age range
  const minAge = typeof params.ageMin === "number" ? params.ageMin : parseInt(params.ageMin || "", 10);
  const maxAge = typeof params.ageMax === "number" ? params.ageMax : parseInt(params.ageMax || "", 10);

  if (!isNaN(minAge) && !isNaN(maxAge)) {
    query.age = { $gte: minAge, $lte: maxAge };
  } else if (!isNaN(minAge)) {
    query.age = { $gte: minAge };
  } else if (!isNaN(maxAge)) {
    query.age = { $lte: maxAge };
  }

  // 7. City filter (exact or prefix, escaped)
  if (params.city && typeof params.city === "string" && params.city.trim()) {
    query.city = { $regex: `^${escapeRegex(params.city.trim())}`, $options: "i" };
  }

  // 8. Date range (Asia/Kolkata boundary)
  if (params.from || params.to) {
    const dateQuery: { $gte?: Date; $lte?: Date } = {};
    if (params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)) {
      dateQuery.$gte = istStartOfDay(params.from);
    }
    if (params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)) {
      dateQuery.$lte = istEndOfDay(params.to);
    }
    if (dateQuery.$gte || dateQuery.$lte) {
      query.createdAt = dateQuery;
    }
  }

  return query;
}
