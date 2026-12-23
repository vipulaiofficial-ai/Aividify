import clsx from "clsx";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import type { Plan } from "@/lib/types";
import { money, number, resolutionLabel } from "@/lib/format";

/** The same plan cards on the landing page and inside the app, with a different action in each. */
export function PlanGrid({ plans, action, highlight }: { plans: Plan[]; action: (plan: Plan) => ReactNode; highlight?: string }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      {plans.map((plan) => (
        <article key={plan.id} className={clsx("flex flex-col rounded-2xl p-5", plan.id === highlight ? "border border-violet/60 bg-[linear-gradient(170deg,rgb(154_107_255/0.24),rgb(47_123_255/0.1)_55%,rgb(12_17_40/0.8))]" : "glass")}>
          <h3 className="text-xl font-bold">{plan.name}</h3>
          <p className="mt-1 text-[15px] text-soft">{plan.tagline}</p>
          <p className="mt-5 font-display text-4xl font-bold">
            {plan.contact_sales ? "Custom" : money(plan.price_cents, plan.currency)}
            {!plan.contact_sales && plan.price_cents > 0 && <span className="ml-1 font-sans text-base font-normal text-faint">/ month</span>}
          </p>
          <ul className="mt-5 mb-6 flex-1 space-y-2.5 text-[15px]">
            {[
              plan.contact_sales ? null : `${number(plan.monthly_credits)} credits each month`,
              `Up to ${resolutionLabel(plan.max_resolution)}, ${plan.max_duration} seconds per video`,
              `${plan.max_concurrent_jobs} ${plan.max_concurrent_jobs === 1 ? "generation" : "generations"} at a time`,
              ...plan.features,
            ].filter(Boolean).map((line) => (
              <li key={line} className="flex gap-2.5"><Check className="mt-1 size-4 shrink-0 text-violet" /><span>{line}</span></li>
            ))}
          </ul>
          {action(plan)}
        </article>
      ))}
    </div>
  );
}
