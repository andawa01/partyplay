# PartyPlay — Database Specification

**Database:** PostgreSQL 17 (`partyplay`)
**ORM:** Prisma 6 (`server/prisma/schema.prisma`)
**Status:** reflects the schema *as implemented* through Phase 4 on `fix/phase4-platform`. Sections 4.1–4.20 document the Phase 2.2 baseline; §4.21–§4.24 add the models introduced by the Phase 1–3 remediation.

This document is the reference for the PartyPlay data model: entities, field
constraints, relationships, and the inventory / pricing / payment rules the API
must enforce. Anything marked **app-enforced** is not protected by a database
constraint and must be validated in the service layer.

---

## 1. Scope

PartyPlay is an equipment-rental business (bouncing castles, chairs, tents,
packages). There are **no customer accounts** — only staff log in. Customers
exist as contact records attached to bookings.

Out of scope for this document: API shapes, authentication flows, UI.

---

## 2. Entity overview

| # | Model | Responsibility |
|---|-------|----------------|
| 1 | `Admin` | Staff credentials and role |
| 2 | `SiteSetting` | Business profile, contact/social links, hold window |
| 3 | `Category` | Self-referencing catalogue tree (groups + leaf categories) |
| 4 | `Equipment` | Rentable item, pricing, limits |
| 5 | `EquipmentInventory` | Units owned per equipment (the stock ceiling) |
| 6 | `Package` | Bundle sold at a package price |
| 7 | `PackageItem` | Equipment + quantity included in a package |
| 8 | `Customer` | Name / phone / optional email |
| 9 | `Booking` | Rental request: dates, status, agreed totals, delivery |
| 10 | `BookingItem` | Equipment line on a booking (price frozen) |
| 11 | `PackageBooking` | Package line on a booking (name + price frozen) |
| 12 | `BookingPackageItem` | Equipment contents of a booked package (frozen) |
| 13 | `StockHold` | Temporary reservation owned by a pending booking |
| 14 | `BookingStatusHistory` | Audit trail of status transitions |
| 15 | `Payment` | Manual payment records against a booking |
| 16 | `Offer` | Promotions (loose reference to equipment/package) |
| 17 | `TransportProvider` | Delivery/transport contacts |
| 18 | `EquipmentBlackout` | Date-specific maintenance downtime for an equipment item |
| 19 | `PaymentRefund` | Money returned against a paid payment |
| 20 | `BookingEdit` | Audit snapshot of an explicit date/item edit |
| 21 | `AuditLog` | Append-only auth, payment and catalogue/settings audit trail |
| 22 | `IdempotencyKey` | Durable replay record for booking and payment creation |
| 23 | `OfferRedemption` | Per-booking and per-customer promo-code usage |
| 24 | `BusinessClosure` | Whole-day business closures that block bookings |

Enums: `Role`, `DiscountType`, `OfferAppliesTo`, `BookingStatus`, `FulfilmentMethod`,
`StockHoldStatus`, `PaymentMethod`, `PaymentStatus`.

---

## 3. ERD

```mermaid
erDiagram
    ADMIN ||--o| SITE_SETTING : owns
    ADMIN ||--o{ BOOKING : handles
    ADMIN ||--o{ PAYMENT : records
    ADMIN ||--o{ PAYMENT_REFUND : returns
    ADMIN ||--o{ BOOKING_EDIT : edits
    ADMIN ||--o{ BOOKING_STATUS_HISTORY : changes

    CATEGORY ||--o{ CATEGORY : parent_of
    CATEGORY ||--o{ EQUIPMENT : contains

    EQUIPMENT ||--o| EQUIPMENT_INVENTORY : stock_level
    EQUIPMENT ||--o{ EQUIPMENT_BLACKOUT : unavailable_on
    EQUIPMENT ||--o{ PACKAGE_ITEM : included_in
    PACKAGE ||--o{ PACKAGE_ITEM : bundles

    CUSTOMER ||--o{ BOOKING : places

    BOOKING ||--o{ BOOKING_ITEM : contains
    EQUIPMENT ||--o{ BOOKING_ITEM : booked_as

    BOOKING ||--o{ PACKAGE_BOOKING : selects
    PACKAGE ||--o{ PACKAGE_BOOKING : booked_as

    PACKAGE_BOOKING ||--o{ BOOKING_PACKAGE_ITEM : snapshots
    EQUIPMENT ||--o{ BOOKING_PACKAGE_ITEM : frozen_ref

    BOOKING ||--o{ STOCK_HOLD : reserves
    EQUIPMENT ||--o{ STOCK_HOLD : held_as

    BOOKING ||--o{ PAYMENT : receives
    PAYMENT ||--o{ PAYMENT_REFUND : refunded_by
    BOOKING ||--o{ BOOKING_EDIT : revised_by
    BOOKING ||--o{ BOOKING_STATUS_HISTORY : audited_by

    ADMIN ||--o{ PASSWORD_RESET_TOKEN : issues

    ADMIN {
        string id PK
        string email UK
        string password
        string role
        int sessionVersion
        datetime createdAt
    }
    PASSWORD_RESET_TOKEN {
        string id PK
        string adminId FK
        string tokenHash UK
        datetime expiresAt
        datetime usedAt
        datetime createdAt
    }
    SITE_SETTING {
        string id PK
        string adminId UK
        string businessName
        int holdMinutes
        int defaultDurationDays
        string currency
    }
    CATEGORY {
        string id PK
        string slug UK
        string name
        boolean isGroup
        string parentId FK
    }
    EQUIPMENT {
        string id PK
        string slug UK
        string name UK
        string categoryId FK
        decimal pricePerDay
        decimal pricePerWeek
        decimal flatPrice
        string pricingMode
        int minQuantity
        int maxQuantity
        boolean isActive
    }
    EQUIPMENT_INVENTORY {
        string id PK
        string equipmentId FK
        int total
    }
    EQUIPMENT_BLACKOUT {
        string id PK
        string equipmentId FK
        date startDate
        date endDate
        string reason
    }
    PACKAGE {
        string id PK
        string slug UK
        string name
        decimal price
        int duration
        boolean isActive
    }
    PACKAGE_ITEM {
        string id PK
        string packageId FK
        string equipmentId FK
        int quantity
    }
    CUSTOMER {
        string id PK
        string name
        string email UK
        string phone
    }
    BOOKING {
        string id PK
        string code UK
        string customerId FK
        string createdById FK
        date startDate
        date endDate
        string status
        string fulfilmentMethod
        decimal totalAmount
        decimal transportCharge
        decimal discountAmount
        decimal paidAmount
        datetime holdExpiresAt
    }
    BOOKING_ITEM {
        string id PK
        string bookingId FK
        string equipmentId FK
        int quantity
        decimal unitPrice
        decimal priceForPeriod
        int days
    }
    PACKAGE_BOOKING {
        string id PK
        string bookingId FK
        string packageId FK
        int quantity
        string packageName
        decimal packagePrice
    }
    BOOKING_PACKAGE_ITEM {
        string id PK
        string packageBookingId FK
        string equipmentId FK
        string equipmentName
        int quantity
    }
    STOCK_HOLD {
        string id PK
        string bookingId FK
        string equipmentId FK
        int quantity
        string status
        datetime expiresAt
        datetime releasedAt
    }
    BOOKING_STATUS_HISTORY {
        string id PK
        string bookingId FK
        string adminId FK
        string fromStatus
        string toStatus
    }
    PAYMENT {
        string id PK
        string bookingId FK
        string paidById FK
        decimal amount
        string method
        string status
        string providerRef
    }
    OFFER {
        string id PK
        string slug UK
        string discountType
        decimal discountValue
        string appliesTo
        string appliesToId
        string code UK
    }
    TRANSPORT_PROVIDER {
        string id PK
        string name
        string phone UK
    }
```

The diagram shows the Phase 2.2 baseline. The Phase 1–3 additions (`AuditLog`,
`IdempotencyKey`, `OfferRedemption`, `BusinessClosure`) and the new fields are detailed
in §4.21–§4.24 and the migration history.

`Offer` and `TransportProvider` themselves have no foreign keys; `OfferRedemption` does
reference `Offer`. `Offer.appliesToId` remains a **loose reference** (an equipment or
package id depending on `appliesTo`) and is *not* protected by a foreign key — deleted
equipment leaves dangling offers (app-enforced cleanup).

---

## 4. Field constraints

Type mapping: Prisma `String` → `text`, `Decimal @db.Decimal(10,2)` →
`numeric(10,2)`, `DateTime` → `timestamp(3)`, `DateTime @db.Date` → `date`,
`@db.VarChar(n)` → `varchar(n)`.

Foreign-key actions follow Prisma defaults unless stated: **required relation →
`ON DELETE RESTRICT`**, **optional relation → `ON DELETE SET NULL`**, updates
cascade. Explicit actions are noted.

**CHECK constraints** cannot be expressed in Prisma's schema language, so they
live in a hand-written migration
(`20261113194645_harden_booking_index_and_check_constraints`). Prisma does not
see them and will never drop them; add new ones the same way, not in
`schema.prisma`. Rows listed as **DB-enforced** are rejected by PostgreSQL;
**app-enforced** rules exist only in the service layer.

### 4.1 Admin

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `email` | text | no | — | **UNIQUE**, login identifier |
| `name` | text | yes | — | |
| `password` | text | no | — | bcrypt hash, cost 12; at least 8 characters with uppercase, lowercase and a number (app-enforced) |
| `role` | `Role` | no | `STAFF` | `OWNER`, `ADMIN` or `STAFF` |
| `isActive` | boolean | no | `true` | A disabled account cannot sign in and is rejected by `requireAdmin` |
| `sessionVersion` | integer | no | `0` | Bumped by password change/reset or account disable; JWT `ver` must match |
| `failedLoginAttempts` | integer | no | `0` | Consecutive failed logins; reset on success or when the lock window expires |
| `lastFailedLoginAt` | timestamp(3) | yes | — | Start of the current 15-minute failure window |
| `lockedUntil` | timestamp(3) | yes | — | Account lock expiry after five failures |
| `createdAt` | timestamp(3) | no | `now()` | |
| `updatedAt` | timestamp(3) | no | auto | |

### 4.1.1 PasswordResetToken

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `adminId` | text | no | — | FK → `Admin.id`, `CASCADE` on delete |
| `tokenHash` | text | no | — | **UNIQUE**, SHA-256 hex of the raw token |
| `expiresAt` | timestamp(3) | no | — | 30 minutes after issue |
| `usedAt` | timestamp(3) | yes | — | Set when consumed or superseded |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(adminId, createdAt)`, `(expiresAt)`, unique `(tokenHash)`.

**App-enforced:** only the hash is stored; the raw token is printed once by
`npm run admin:reset-link -- <email>`. Issuing a new token marks every unused
token for that admin as used. Consuming a token also bumps `Admin.sessionVersion`,
so existing sessions stop working. Rows more than 7 days past expiry or use are
deleted whenever a new token is issued.

### 4.2 Category

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `slug` | text | no | — | **UNIQUE**, kebab-case (app-enforced regex) |
| `name` | text | no | — | |
| `description` | text | yes | — | |
| `isGroup` | boolean | no | `false` | group node that holds sub-categories |
| `parentId` | text | yes | — | FK → `Category.id`, `SET NULL` on delete |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: `(parentId)`, unique `(slug)`.

**App-enforced:** deletion is rejected while `Equipment` rows reference the
category (see `routes/categories.ts`).

### 4.3 Equipment

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `slug` | text | no | — | **UNIQUE** |
| `name` | text | no | — | **UNIQUE** |
| `categoryId` | text | no | — | FK → `Category.id`, `RESTRICT` |
| `description` | text | yes | — | |
| `imageUrl` | varchar(2048) | yes | — | Cloudinary secure URL |
| `imagePublicId` | varchar(128) | yes | — | asset handle; admin responses only |
| `note` | text | yes | — | e.g. "requires a flat, dry surface" |
| `pricePerDay` | numeric(10,2) | yes | — | daily rate |
| `pricePerWeek` | numeric(10,2) | yes | — | weekly rate |
| `flatPrice` | numeric(10,2) | yes | — | flat per-unit price, ignores duration |
| `pricingMode` | `PricingMode` | no | `PER_DAY` | D3: which price field applies |
| `minQuantity` | int | no | `1` | per booking line |
| `maxQuantity` | int | no | `10` | per booking line |
| `isActive` | boolean | no | `true` | public visibility |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: `(categoryId)`, unique `(slug)`.

**DB-enforced:** `minQuantity >= 1` and `maxQuantity >= minQuantity`.
**App-enforced:** `pricingMode` decides which field is used — `PER_DAY` needs
`pricePerDay`, `FLAT` needs `flatPrice`. The pricing service rejects a missing price
rather than charging zero. `pricePerWeek` is unused in the MVP (D3). Cloudinary
`imagePublicId` is never returned by public endpoints; replacing/removing a managed
image deletes the old asset best-effort.

### 4.4 EquipmentInventory

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `equipmentId` | text | no | — | FK → `Equipment.id`, **CASCADE** |
| `total` | int | no | `0` | units actually owned — the stock ceiling |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Unique `(equipmentId)` — one row per equipment. This is the *only* place stock
totals live; reserved counts are always derived, never stored.

**DB-enforced:** `total >= 0`.

### 4.5 Package

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `slug` | text | no | — | **UNIQUE** |
| `name` | text | no | — | not unique (unlike equipment `name`) |
| `description` | text | yes | — | |
| `imageUrl` | varchar(2048) | yes | — | Cloudinary secure URL |
| `imagePublicId` | varchar(128) | yes | — | asset handle; admin responses only |
| `price` | numeric(10,2) | **no** | — | current package price |
| `minQuantity` | int | no | `1` | minimum guests |
| `maxQuantity` | int | yes | — | optional guest cap |
| `duration` | int | yes | — | recommended rental days |
| `isFeatured` | boolean | no | `false` | homepage highlight |
| `isActive` | boolean | no | `true` | |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: unique `(slug)`.

**DB-enforced:** `minQuantity >= 1`; `maxQuantity` is null or
`>= minQuantity`; `duration` is null or `>= 1`.

**App-enforced:** `imagePublicId` stays admin-only. Replacing/removing a managed
image deletes the previous Cloudinary asset best-effort; deleting a package does the
same after its rows are gone.

### 4.6 PackageItem

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `packageId` | text | no | — | FK → `Package.id`, **CASCADE** |
| `equipmentId` | text | no | — | FK → `Equipment.id`, `RESTRICT` |
| `quantity` | int | no | `1` | units per package |

Unique `(packageId, equipmentId)` — one line per equipment per package; repeats
are expressed by increasing `quantity`. Indexes: `(packageId)`, `(equipmentId)`.

**DB-enforced:** `quantity >= 1`.

### 4.7 Customer

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `name` | text | no | — | |
| `email` | text | yes | — | **UNIQUE**; Postgres allows many `NULL`s |
| `phone` | text | yes | — | not unique — households may share a phone; exactly 10 digits (app-enforced) |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: unique `(email)`, `(email)`.

### 4.8 Booking

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `code` | text | no | `uuid()` | **UNIQUE** — public reference (`PP-XXXXXX` generated app-side; the default is only a fallback) |
| `customerId` | text | no | — | FK → `Customer.id`, `RESTRICT` |
| `startDate` | date | no | — | inclusive rental start |
| `endDate` | date | no | — | inclusive rental end |
| `status` | `BookingStatus` | no | `PENDING` | see §6 |
| `fulfilmentMethod` | `FulfilmentMethod` | no | `COLLECTION` | D4; app-enforced address requirement |
| `notes` | text | yes | — | internal |
| `specialRequests` | text | yes | — | customer-supplied |
| `totalAmount` | numeric(10,2) | **no** | — | agreed total at submission |
| `transportCharge` | numeric(10,2) | no | `0` | owner-confirmed delivery fee |
| `discountAmount` | numeric(10,2) | no | `0` | |
| `paidAmount` | numeric(10,2) | no | `0` | **derived cache**, see §7.3 |
| `currency` | text | no | `"KES"` | |
| `createdById` | text | yes | — | FK → `Admin.id`, `SET NULL`; null = submitted by customer/staff intake |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |
| `approvedAt` | timestamp(3) | yes | — | |
| `cancelledAt` | timestamp(3) | yes | — | |
| `fulfilmentDate` | timestamp(3) | yes | — | actual delivery/event date |
| `deliveredBy` | text | yes | — | driver/boda name |
| `dropoffAddress` / `dropoffNotes` | text | yes | — | |
| `pickupAddress` / `pickupNotes` | text | yes | — | |
| `holdExpiresAt` | timestamp(3) | yes | — | summary of the pending hold window; authoritative per-item expiry lives on `StockHold.expiresAt` |
| `guestCount` | integer | yes | — | Required when a package is selected; checked against the package min/max (P3-04) |
| `rescheduleCount` | integer | no | `0` | Guest reschedules used; capped by the service (P3-03) |

Indexes: `(customerId)`, `(status)`, `(createdById)`, unique `(code)`, and
`(status, startDate, endDate)` for availability/overlap queries.

**DB-enforced:** `endDate >= startDate` (equal dates are a valid one-day rental).
**App-enforced:** `totalAmount >= 0`; `paidAmount <= totalAmount`.

### 4.9 BookingItem

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE** |
| `equipmentId` | text | no | — | FK → `Equipment.id`, `RESTRICT` |
| `quantity` | int | no | — | units requested |
| `unitPrice` | numeric(10,2) | no | — | **snapshot** of the price used |
| `priceForPeriod` | numeric(10,2) | no | — | computed line total for the rental period |
| `days` | int | no | — | billable days for this line |

Indexes: `(bookingId)`, `(equipmentId)`.

**DB-enforced:** `quantity >= 1` and `days >= 1`. No unique
`(bookingId, equipmentId)` — duplicate lines are structurally allowed (see §8).

### 4.10 PackageBooking

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `packageId` | text | no | — | FK → `Package.id`, `RESTRICT` |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE** |
| `quantity` | int | no | `1` | how many of this package |
| `packageName` | text | no | — | **snapshot** |
| `packagePrice` | numeric(10,2) | no | — | **snapshot** per package |
| `createdAt` | timestamp(3) | no | `now()` | |

Unique `(packageId, bookingId)` — a booking can reference a package only once;
multiples go through `quantity`. Indexes: `(bookingId)`.

**DB-enforced:** `quantity >= 1`.

### 4.11 BookingPackageItem

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `packageBookingId` | text | no | — | FK → `PackageBooking.id`, **CASCADE** |
| `equipmentId` | text | yes | — | FK → `Equipment.id`, **SET NULL** — snapshot survives deletion |
| `equipmentName` | text | no | — | **snapshot** |
| `quantity` | int | no | — | **total units**, package `quantity` already multiplied in |

Indexes: `(packageBookingId)`, `(equipmentId)`.

This table exists so a booked package's contents are **rows, not JSON**. That
makes `SUM(quantity)` aggregation possible for availability, which a `TEXT`
column (the previous `PackageBooking.itemsSnapshot`) could not do.

**DB-enforced:** `quantity >= 1`.

### 4.12 StockHold

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE** |
| `equipmentId` | text | no | — | FK → `Equipment.id`, **CASCADE** |
| `quantity` | int | no | — | units held |
| `status` | `StockHoldStatus` | no | `ACTIVE` | |
| `expiresAt` | timestamp(3) | **no** | — | window end |
| `releasedAt` | timestamp(3) | yes | — | set when released/consumed/expired |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Unique `(bookingId, equipmentId)` — one hold per equipment per booking.
Indexes: `(equipmentId, status)` (availability path), `(expiresAt)` (sweeper
scan), `(bookingId)`.

**DB-enforced:** `quantity >= 1`. **App-enforced:** `expiresAt > createdAt`.

### 4.13 BookingStatusHistory

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE** |
| `fromStatus` | `BookingStatus` | yes | — | null on the first record |
| `toStatus` | `BookingStatus` | no | — | |
| `reason` | text | yes | — | |
| `note` | text | yes | — | |
| `adminId` | text | yes | — | FK → `Admin.id`, `SET NULL` |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(bookingId)`, `(adminId)`.

### 4.14 Payment

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `bookingId` | text | no | — | FK → `Booking.id`, `RESTRICT` |
| `paidById` | text | yes | — | FK → `Admin.id`, `SET NULL` |
| `amount` | numeric(10,2) | no | — | |
| `method` | `PaymentMethod` | no | — | |
| `status` | `PaymentStatus` | no | `PENDING` | |
| `providerRef` | text | yes | — | e.g. M-Pesa receipt, not unique |
| `description` | text | yes | — | |
| `paidAt` | timestamp(3) | yes | — | null until confirmed |
| `payerPhone` | text | yes | — | MSISDN used for the STK attempt |
| `checkoutRequestId` | text | yes | — | **UNIQUE** Daraja checkout id |
| `merchantRequestId` | text | yes | — | Daraja merchant request id |
| `resultCode` | integer | yes | — | Daraja callback result |
| `resultDesc` | text | yes | — | Daraja callback description |
| `mpesaReceiptNumber` | text | yes | — | **UNIQUE** M-Pesa receipt |
| `rawCallback` | jsonb | yes | — | Original callback envelope |
| `callbackReceivedAt` | timestamp(3) | yes | — | When the callback settled the attempt |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: `(bookingId)`, `(status)`, unique `(checkoutRequestId)` and
`(mpesaReceiptNumber)`. Refunds are rows in `PaymentRefund`.

**App-enforced:** `amount > 0` with at most two decimals; a payment may not exceed the
booking's outstanding balance. `status` becomes `REFUNDED` when refunds cover the full
amount; partial refunds leave it `PAID`. Duplicate callbacks are no-ops; a callback for
an unknown or already-settled checkout does not create a second payment.

### 4.15 Offer

Loose promotion container; no foreign keys.

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `slug` | text | no | — | **UNIQUE** |
| `name` | text | no | — | |
| `description` | text | yes | — | |
| `discountType` | `DiscountType` | no | — | |
| `discountValue` | numeric(10,2) | no | — | percent or amount; validation depends on type |
| `appliesTo` | `OfferAppliesTo` | no | — | |
| `appliesToId` | text | yes | — | equipment/package id, **not** a FK |
| `code` | text | yes | — | **UNIQUE**; null = automatic offer |
| `startsAt` / `endsAt` | timestamp(3) | yes | — | null = open-ended |
| `isActive` | boolean | no | `true` | |
| `maxRedemptions` | integer | yes | — | Per-code cap; null = unlimited (P3-05) |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: `(appliesTo, appliesToId)`, unique `(code)`, `(code)` lookup. Redemptions are rows
in `OfferRedemption`.

**App-enforced:** `PERCENTAGE` requires `discountValue BETWEEN 0 AND 100`;
`FIXED_AMOUNT` requires `discountValue > 0`; `ONE_EQUIPMENT` / `ONE_PACKAGE`
require `appliesToId`; other scopes must leave it null.

### 4.16 TransportProvider

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `name` | text | no | — | |
| `phone` | text | no | — | **UNIQUE**, exactly 10 digits (app-enforced) |
| `serviceArea` | text | yes | — | |
| `notes` | text | yes | — | |
| `isActive` | boolean | no | `true` | |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

### 4.17 SiteSetting

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `adminId` | text | no | — | FK → `Admin.id`, **CASCADE**, **UNIQUE** — one profile per admin |
| `businessName` | text | no | `"PartyPlay"` | |
| `contactPhone` | text | yes | — | |
| `contactWhatsApp` | text | yes | — | |
| `contactEmail` | text | yes | — | |
| `address` | text | yes | — | |
| `aboutText` | text | yes | — | |
| `facebookUrl` / `instagramUrl` / `tiktokUrl` / `xUrl` | text | yes | — | |
| `defaultDurationDays` | int | no | `1` | used when a booking omits duration |
| `holdMinutes` | int | no | `120` | pending-request hold window |
| `minNoticeHours` | int | no | `0` | minimum hours before a booking may start; `0` disables the rule (P3-01) |
| `sameDayCutoffHour` | int | yes | — | hour after which next-day bookings are blocked (P3-01) |
| `currency` | text | no | `"KES"` | |
| `updatedAt` | timestamp(3) | no | auto | |

### 4.18 EquipmentBlackout

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `equipmentId` | text | no | — | FK → `Equipment.id`, **CASCADE** |
| `startDate` | date | no | — | first blocked day, inclusive |
| `endDate` | date | no | — | last blocked day, inclusive |
| `reason` | text | no | — | admin-only maintenance note |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Indexes: `(equipmentId, startDate, endDate)`, `(startDate, endDate)`.

**DB-enforced:** `endDate >= startDate`.
**App-enforced:** an overlapping blackout for the same equipment is rejected; delete and
recreate the window instead of stacking duplicates. Blackouts do not cancel existing
bookings, and confirmation is refused while an overlapping blackout exists.

### 4.19 PaymentRefund

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `paymentId` | text | no | — | FK → `Payment.id`, **RESTRICT** |
| `amount` | numeric(10,2) | no | — | money returned, positive |
| `reason` | text | no | — | required admin note |
| `reference` | varchar(128) | yes | — | M-Pesa reversal / bank reference |
| `refundedAt` | timestamp(3) | no | `now()` | when the money left |
| `refundedById` | text | yes | — | FK → `Admin.id`, `SET NULL` |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(paymentId)`, `(refundedAt)`.

**DB-enforced:** `amount > 0`.
**App-enforced:** only a `PAID` payment can be refunded; the sum of its refunds cannot
exceed the original payment amount. Refund rows are immutable, and a fully refunded
payment cannot be edited or deleted.

### 4.20 BookingEdit

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE** |
| `adminId` | text | yes | — | FK → `Admin.id`, `SET NULL` |
| `note` | text | yes | — | optional reason for the change |
| `previousStartDate` / `previousEndDate` | date | no | — | dates before the edit |
| `newStartDate` / `newEndDate` | date | no | — | dates after the edit |
| `previousTotalAmount` / `newTotalAmount` | numeric(10,2) | no | — | totals before/after |
| `previousSnapshot` / `newSnapshot` | jsonb | no | — | frozen equipment and package lines |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(bookingId)`, `(adminId)`.

**DB-enforced:** both stored date ranges are ordered and both totals are non-negative.
**App-enforced:** edits are allowed only on `PENDING` / `CONFIRMED` bookings; the new
selection is availability-checked and repriced from the current catalogue before the
snapshots are replaced.

### 4.21 AuditLog

Append-only history written by auth, payment and catalogue/settings services. It has no
FK to `Admin`, deliberately: deleting an account must not erase its actions.

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `actorType` | text | yes | — | `ADMIN`, `CUSTOMER` or `SYSTEM` |
| `actorId` | text | yes | — | Plain id, not a FK |
| `action` | text | no | — | Stable dotted action, e.g. `auth.login.failed`, `payment.deleted` |
| `entityType` / `entityId` | text | yes | — | Target record, when applicable |
| `ip` / `userAgent` | text | yes | — | Request context; never stores passwords or tokens |
| `metadata` | jsonb | yes | — | Action-specific details, including before/after snapshots |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(action, createdAt)`, `(actorId, createdAt)`, `(entityType, entityId)`.
**App-enforced:** append-only. There is no update/delete endpoint; retention removes rows
after 7 years.

### 4.22 IdempotencyKey

Durable replay record for public booking creation and admin payment recording. A row is
claimed before the business transaction, then completed or failed with the result.

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `key` | varchar(128) | no | — | Client `Idempotency-Key` |
| `scope` | varchar(128) | no | — | Operation namespace, e.g. booking creation |
| `actorType` / `actorId` | text | yes | — | Admin or guest capability that owns the key |
| `requestHash` | varchar(64) | no | — | Hash of the canonical request body |
| `state` | text | no | `IN_PROGRESS` | `IN_PROGRESS`, `COMPLETED` or `FAILED` |
| `statusCode` | integer | yes | — | Stored response status for replay |
| `responseBody` | jsonb | yes | — | Stored response body for replay |
| `completedAt` | timestamp(3) | yes | — | Set when the result is stored |
| `expiresAt` | timestamp(3) | no | — | 30 days after creation, then retention deletes it |
| `createdAt` / `updatedAt` | timestamp(3) | no | `now()` / auto | |

Unique `(key, scope)`; indexes `(expiresAt)` and `(state, updatedAt)`.
**App-enforced:** same key + same body replays the original response; same key + different
body returns `409 IDEMPOTENCY_CONFLICT`.

### 4.23 OfferRedemption

One row per booking that used a promo code. The two unique keys enforce one redemption
per booking and one per customer per offer.

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `offerId` | text | no | — | FK → `Offer.id`, **CASCADE** |
| `bookingId` | text | no | — | FK → `Booking.id`, **CASCADE**, **UNIQUE** |
| `customerId` | text | no | — | FK → `Customer.id`, **CASCADE** |
| `code` | text | no | — | Redeemed code, kept for reporting |
| `createdAt` | timestamp(3) | no | `now()` | |

Unique `(offerId, customerId)`; indexes `(code)`, `(offerId)`.
**App-enforced:** the redemption is created in the booking transaction after the offer,
window, target and per-code cap are rechecked under an offer lock.

### 4.24 BusinessClosure

Whole-day closures (holidays, staff rest days). Any overlap with a booking range makes the
range unbookable even when every item is free.

| Field | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | no | `uuid()` | PK |
| `startDate` | date | no | — | First closed day, inclusive |
| `endDate` | date | no | — | Last closed day, inclusive |
| `reason` | text | no | — | Required, shown to customers |
| `createdAt` | timestamp(3) | no | `now()` | |

Indexes: `(startDate, endDate)`.
**App-enforced:** overlapping closures are rejected; creation and confirmation check the
range; deleting a closure restores availability without data repair (P3-02).

---

## 5. Enums

| Enum | Values |
|---|---|
| `Role` | `OWNER`, `ADMIN`, `STAFF` |
| `DiscountType` | `PERCENTAGE`, `FIXED_AMOUNT` |
| `OfferAppliesTo` | `ALL_BOOKINGS`, `ALL_EQUIPMENT`, `ALL_PACKAGES`, `ONE_EQUIPMENT`, `ONE_PACKAGE` |
| `BookingStatus` | `PENDING`, `CONFIRMED`, `REJECTED`, `CANCELLED`, `COMPLETED`, `EXPIRED` |
| `FulfilmentMethod` | `DELIVERY`, `COLLECTION` |
| `PricingMode` | `PER_DAY`, `FLAT` |
| `StockHoldStatus` | `ACTIVE`, `CONSUMED`, `RELEASED`, `EXPIRED` |
| `PaymentMethod` | `MANUAL`, `MPESA`, `BANK_TRANSFER`, `CASH`, `OTHER` |
| `PaymentStatus` | `PENDING`, `PAID`, `FAILED`, `REFUNDED` |

---

## 6. Booking lifecycle

```
PENDING ──confirm──▶ CONFIRMED ──fulfil───▶ COMPLETED
   │                    │
   │                    └──cancel──────▶ CANCELLED
   ├──reject──────────────────────────▶ REJECTED
   ├──cancel──────────────────────────▶ CANCELLED
   └──hold lapses (system)────────────▶ EXPIRED
```

Every transition writes a `BookingStatusHistory` row (`fromStatus` → `toStatus`,
optional `adminId`).

### 6.1 Hold lifecycle

| Trigger | `StockHold.status` | Effect on availability |
|---|---|---|
| Booking submitted (`PENDING`) | `ACTIVE` rows created, `expiresAt = now + holdMinutes` | units subtracted |
| Confirmed (`CONFIRMED`) | all rows → `CONSUMED`, `releasedAt = now` | units still subtracted, now via item rows |
| Rejected / cancelled before approval | rows → `RELEASED`, `releasedAt = now` | units returned |
| Window lapses (`expiresAt` passed) | rows → `EXPIRED` (lazy sweep) | units returned once `expiresAt` is in the past |

`ACTIVE` holds are the only status that reserves stock; expired rows are ignored
by time comparison even if not yet swept.

---

## 7. Business rules

### 7.1 Rule A — inventory must account for packages

Availability of an equipment item over a date range is:

```
available = total - reserved - blocked

reserved = Σ BookingItem.quantity          (CONFIRMED, overlapping)
         + Σ BookingPackageItem.quantity   (CONFIRMED, overlapping)
         + Σ StockHold.quantity            (ACTIVE, unexpired, PENDING, overlapping)

blocked  = total                           (an overlapping EquipmentBlackout exists)
```

`available` is clamped at 0 for display. A blackout blocks every unit of that equipment
for the request because the item is physically unavailable, even if only one day of a
multi-day range is affected.

**Overlap is inclusive on both ends.** A booking occupies stock when:

```
booking.startDate <= requested.endDate
AND booking.endDate >= requested.startDate
```

So a booking ending 5 Dec and one starting 5 Dec both consume 5 Dec.

**Worked example (from the design doc):** 10 chairs in stock; a package includes
4 chairs; a customer books 1 package plus 3 extra chairs.

```
BookingPackageItem.quantity = 4   (1 × package quantity 1 × 4 chairs)
BookingItem.quantity        = 3
reserved                    = 7
available                   = 3
```

Requesting more than 3 chairs for those dates must be rejected.

**Status → reservation mapping**

| `BookingStatus` | Counts against stock? | Via |
|---|---|---|
| `PENDING` | yes, until hold expiry | `StockHold` (`ACTIVE`) |
| `CONFIRMED` | yes | `BookingItem` + `BookingPackageItem` |
| `COMPLETED` | no (rental window has passed) | — |
| `REJECTED` | no | — |
| `CANCELLED` | no | — |
| `EXPIRED` | no | — |

Only `CONFIRMED` is queried as reserving; a `COMPLETED` booking cannot overlap a
future range, so it needs no special case. If a booking can be completed *before*
its `endDate`, it must be moved to `CANCELLED` instead.

**Implementation:** `server/src/services/availability.ts` —
`getReservedQuantities()`, `getAvailability()`, `findShortages()`, with blackout windows
read through `server/src/services/blackouts.ts`.

Confirmation re-checks blackouts inside the status transaction. A still-live hold does not
override a maintenance window added after the request arrived.

### 7.2 Rule B — historical prices must not change

Catalogue edits must never rewrite an agreed booking. Frozen fields:

| Frozen value | Stored on | Source |
|---|---|---|
| Equipment price used | `BookingItem.unitPrice` | `Equipment.pricePerDay` / `flatPrice`, per `pricingMode` |
| Line total for the period | `BookingItem.priceForPeriod` | computed at submit |
| Billable days | `BookingItem.days` | `startDate`–`endDate` |
| Package name | `PackageBooking.packageName` | `Package.name` |
| Package price | `PackageBooking.packagePrice` | `Package.price` |
| Package contents | `BookingPackageItem` rows | `PackageItem` rows |
| Included equipment names | `BookingPackageItem.equipmentName` | `Equipment.name` |
| Agreed total | `Booking.totalAmount` | computed at submit |
| Delivery charge | `Booking.transportCharge` | owner-confirmed |
| Discount | `Booking.discountAmount` | offers applied at submit |

Consequences to respect in code:

- Availability must read `BookingPackageItem`, **not** `PackageItem`, for booked
  packages — otherwise a package edit silently changes past consumption.
- Re-pricing a booking is an explicit admin action that rewrites the snapshots
  (F13); it never happens as a side effect of a catalogue update. Every edit stores
  the previous and new line snapshots in `BookingEdit`.
- Editing dates or items is availability-checked with the booking's own existing
  reservation excluded, so a confirmed booking cannot block its own edit.
- Deleting equipment sets `BookingPackageItem.equipmentId` to null but keeps the
  name and quantity, so history survives.

**Total formula:** `totalAmount = Σ BookingItem.priceForPeriod
+ Σ (PackageBooking.packagePrice × PackageBooking.quantity)
+ transportCharge − discountAmount`.

### 7.3 Rule C — payment status is separate from booking status

A booking can be `APPROVED` and unpaid. Payments are independent rows.

```
collected    = Σ Payment.amount      (where status IN ('PAID', 'REFUNDED'))
refunded     = Σ PaymentRefund.amount
outstanding  = max(totalAmount − collected + refunded, 0)
```

- Full refunds set `Payment.status = REFUNDED`; partial refunds leave it `PAID`.
  In both cases the original `Payment.amount` stays as gross collected money and the
  `PaymentRefund` rows carry the offset. `PENDING` and `FAILED` never count.
- `Booking.paidAmount` is a **cache** for listing/UI and stores the net amount
  (`collected − refunded`). `Payment` and `PaymentRefund` rows are the source of truth;
  `paidAmount` must be recomputed inside the same transaction that writes either.
- A new payment may not exceed the outstanding balance. Overpayment is rejected rather
  than kept as an implicit credit; return money with a refund row instead.
- Approval must not require full payment unless the business decides otherwise —
  it is currently a manual decision, not an enforced rule.

---

## 8. Constraints and hardening

### 8.1 Applied

Migration `20261113194645_harden_booking_index_and_check_constraints` adds:

| Constraint | Table | Rule |
|---|---|---|
| `Booking_status_startDate_endDate_idx` | `Booking` | index for `status` + date-range overlap lookups |
| `Booking_dates_check` | `Booking` | `endDate >= startDate` |
| `BookingItem_quantity_check` | `BookingItem` | `quantity >= 1` |
| `BookingItem_days_check` | `BookingItem` | `days >= 1` |
| `PackageBooking_quantity_check` | `PackageBooking` | `quantity >= 1` |
| `BookingPackageItem_quantity_check` | `BookingPackageItem` | `quantity >= 1` |
| `StockHold_quantity_check` | `StockHold` | `quantity >= 1` |
| `PackageItem_quantity_check` | `PackageItem` | `quantity >= 1` |
| `EquipmentInventory_total_check` | `EquipmentInventory` | `total >= 0` |
| `Equipment_quantity_range_check` | `Equipment` | `minQuantity >= 1 AND maxQuantity >= minQuantity` |
| `Package_minQuantity_check` | `Package` | `minQuantity >= 1` |
| `Package_maxQuantity_check` | `Package` | `maxQuantity IS NULL OR maxQuantity >= minQuantity` |
| `Package_duration_check` | `Package` | `duration IS NULL OR duration >= 1` |
| `EquipmentBlackout_dates_check` | `EquipmentBlackout` | `endDate >= startDate` |
| `PaymentRefund_amount_check` | `PaymentRefund` | `amount > 0` |
| `BookingEdit_dates_check` | `BookingEdit` | both stored ranges are ordered |
| `BookingEdit_totals_check` | `BookingEdit` | both stored totals are >= 0 |

The blackout CHECK was added by migration `20261124115958_add_equipment_blackouts`;
the refund CHECK by `20261124124910_add_payment_refunds`; the edit CHECKs by
`20261124131532_add_booking_edits`.

A single-day booking (`startDate = endDate`) is accepted; zero quantities, zero
days, inverted dates and negative stock are rejected with SQLSTATE `23514`.

### 8.2 Remaining gaps

1. **Stock checks are atomic inside stock-consuming transactions.** Booking creation and
   edits, confirmation and payment transitions wrap the check and writes in a
   `Serializable` transaction and take per-equipment `pg_advisory_xact_lock`s in sorted
   order (plus separate booking/payment locks), so concurrent requests cannot both pass
   for the last unit. `GET /api/availability` remains advisory; CHECK constraints cannot
   express "sum of overlapping reservations ≤ total".
2. **Hold expiry — implemented in F7.** Availability and the public lookup expire
   overdue bookings lazily (bounded to the items or code asked about), and
   `jobs/expire-holds.ts` sweeps the rest every `HOLD_SWEEP_INTERVAL_MINUTES`.
   Expiring a booking sets it `EXPIRED`, releases its `ACTIVE` holds and writes a
   history row; the sweep is idempotent.
3. **`BookingItem` has no unique `(bookingId, equipmentId)`.** Duplicate lines
   are allowed. Sums remain correct, but normalise to one line per equipment and
   add the constraint.
4. **`Offer.appliesToId` is not a FK.** Dangling offers after equipment/package
   deletion must be cleaned up in the service layer.
5. **`Offer.discountValue` bounds are app-enforced.** `PERCENTAGE` must be
   0–100 and `FIXED_AMOUNT` must be positive; this is a conditional rule, so it
   needs either a `CHECK` with `discountType` or service validation.
6. **`Equipment` pricing method — resolved in migration 5.** `pricingMode`
   (`PER_DAY` | `FLAT`) decides which price field applies; `pricePerWeek` is
   unused in the MVP.
7. **`Booking.code` — resolved in F6b.** `lib/booking-code.ts` generates
   `PP-` + six base32 characters before insert; the `uuid()` default only keeps
   the column non-null.
8. **`Booking.paidAmount <= totalAmount` is app-enforced** and deliberately not a
   `CHECK`: editing `totalAmount` after taking payment would otherwise make
   legitimate rows unwritable, and a refund can legitimately return the balance to
   zero. New payments are capped in the service; `paidAmount` is recomputed from
   `Payment` and `PaymentRefund` rows. The sum of refunds against one payment is also
   app-enforced because it is a cross-row rule.
9. **`Booking_status_idx` is now redundant** — `(status)` is a prefix of
   `(status, startDate, endDate)`. Safe to drop to save a write per booking.
10. **No `updatedAt` on `BookingPackageItem` / `BookingStatusHistory`.** Fine for
    append-only rows, but note they are immutable by intent.

---

## 9. Migration history

| # | Migration | Summary |
|---|---|---|
| 1 | `20261027133155_full_schema` | Initial full schema |
| 2 | `20261027133627_full_schema_revised` | Category tree, equipment pricing rework, `Customer.email` optional, booking delivery/transport fields, `PackageBooking` snapshots, drop `UserSession` |
| 3 | `20261113194014_phase_2_2_stock_holds_and_package_snapshots` | Add `StockHold` + `StockHoldStatus`, add `BookingPackageItem`, add `PackageBooking.quantity`, drop JSON `PackageBooking.itemsSnapshot` |
| 4 | `20261113194645_harden_booking_index_and_check_constraints` | `(status, startDate, endDate)` index; `CHECK` constraints for quantities and date ranges |
| 5 | `20261115180000_booking_domain_fixes` | `BookingStatus` rebuilt (`CONFIRMED`, `EXPIRED`; `APPROVED`, `NO_SHOW` removed); `Equipment.pricingMode`; `Booking.fulfilmentMethod` |
| 6 | `20261124091858_add_secure_password_resets` | Hashed password-reset tokens and session versioning |
| 7 | `20261124115958_add_equipment_blackouts` | `EquipmentBlackout` plus date-order CHECK |
| 8 | `20261124124910_add_payment_refunds` | `PaymentRefund` plus positive-amount CHECK |
| 9 | `20261124131532_add_booking_edits` | `BookingEdit` audit snapshots plus date/total CHECKs |
| 10 | `20261125114506_add_staff_accounts` | `Admin.isActive` for disabling team accounts |
| 11 | `20261129145552_phase1_security` | Login lockout fields and append-only `AuditLog` |
| 12 | `20261129152816_add_idempotency_keys` | `IdempotencyKey` with unique `(key, scope)` |
| 13 | `20261129161000_add_mpesa_payment_fields` | Daraja attempt/callback fields and unique provider ids |
| 14 | `20261130090335_add_min_notice_fields` | Booking-rule settings and defaults |
| 15 | `20261130090617_fix_min_notice_default` | Correct `minNoticeHours` default to `0` |
| 16 | `20261130091200_backfill_min_notice_zero` | Backfill existing settings rows |
| 17 | `20261130094527_phase3_booking_rules` | Guest count/reschedule, offer caps, `OfferRedemption`, `BusinessClosure` |

Apply with `npm run db:migrate --workspace server` (`prisma migrate dev`).
Check state with `npx prisma migrate status` from `server/`.
