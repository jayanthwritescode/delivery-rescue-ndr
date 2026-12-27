# Dellivery delivery recovery pilot

**Decision note for Ritu Malhotra, Fatima and Karan · Four-week pilot**

## Recommendation

Start with a small, supervised group of cash-on-delivery shipments. Give customers a chance to correct a failed attempt while the courier can still act. Use chat for the routine questions and let Fatima’s desk own exceptions. Before increasing volume, show that customers receive the intended change, each booking reaches the courier once and contact stops on request.

## What breaks today

Dellivery estimates that 18% of cash-on-delivery orders fail on the first attempt. Forty people in Gurugram call from a spreadsheet and reach about 35% of customers, sometimes after the parcel is already returning. Each return costs a brand ₹150–200 in freight. A previous vendor’s retries put the same shipment on a courier’s run twice. A faster answer only helps if the courier receives one correct instruction.

Ritu needs a credible return rate and cost per rescue. Fatima needs a live queue, the customer’s own words and immediate control. Karan needs predictable API traffic and evidence when a write times out. Customers need a clear choice in their language, including the choice to decline further contact.

## What the supplied data tells us

The pilot file contains 2,000 distinct shipments across ten brands and ten cities. All are cash on delivery. Only 985 records describe attempt one. The remaining 1,015 describe attempt two, so this file cannot establish the first-attempt failure rate.

- Unreachable customers account for 757 cases and future delivery requests for 270. Together these make up 51.35% of the queue, making scheduling the first workflow to test.
- Of 462 address issues, 176 mention a pincode mismatch, 151 a missing house number and 135 a missing landmark. Ask for the missing detail and check serviceability.
- Of 266 refusals, 130 say the customer did not order. Clarify before discussing a return. Another 245 shipments failed because cash was unavailable.
- Language preference is missing on 613 records. The separate 300-example conversation set includes 88 Hinglish conversations. Start simply when preference is unknown and adapt to the reply.

## Proposed workflow and boundaries

Poll open reports because webhooks can drop. Post a brand-specific question in the web chat and record the opening time. Ask for one clear confirmation before updating the address, changing payment mode, arranging another attempt or returning the parcel. Allow today through three days ahead in India, excluding Sundays. Dellivery sends payment links. An address correction alone creates no booking.

If unanswered, send one reminder and then hand off. Initial assumptions are 30 minutes to remind and another 60 minutes to escalate. Takeover pauses automation. End hostile exchanges politely. STOP suppresses further contact immediately. Never promise refunds, discounts or free shipping. Keep customer details out of external AI services.

This build demonstrates web chat and sandbox writes. Live WhatsApp delivery, voice calls, payment collection and courier dispatch remain outside scope. Before live traffic, require authenticated desk access, agreed retention, current suppression lists and a channel with delivery receipts.

## How we will judge the pilot

The client’s four-week goals are to reach customers within 30 minutes of failure, reduce pilot-brand returns from 31% to below 24%, exceed 70% successful reattempts and keep median resolution under two hours. Confirm the denominator and observation window behind 31% before comparing results. A web post establishes when outreach began. A booked slot counts as a rescue proxy until the courier records delivery.

**Week one.** Run in review mode first. Then randomly assign eligible shipments within each brand and attempt number to the new workflow or existing desk. Compare contact latency, replies, handoffs, incorrect actions and resolution times daily. Review missed language switches, rejected pincodes, API delays and overdue cases. Stop expansion on any duplicate run or contact after STOP. Reconcile uncertain writes before retrying manually.

Join both groups to final delivery and return scans after equal follow-up. Track messaging, hosting, inference and desk minutes separately. Divide total cost by distinct rescued shipments, flag assumptions and explain any estimate above ₹10. Only a measured reduction in returns supports a freight savings claim.

*Sources include Dellivery’s client brief, kickoff transcript and counts from both v1.1 pilot files. No rollout outcomes have been observed.*
