"use client";

/**
 * ShareViewer — Client component for the accountant share viewer.
 *
 * Responsibilities:
 *   1. Extract the AES-256-GCM decryption key from the URL fragment (#k=...).
 *   2. Fetch the encrypted snapshot from GET /api/shares/[id].
 *   3. Decrypt using the Web Crypto API (never sends the key to the server).
 *   4. Render the expense table, category totals, and Recharts charts.
 *   5. Provide CSV download and PDF export (jsPDF + jsPDF-autotable).
 *   6. Fetch and decrypt a receipt photo when it is opened, in a lightbox.
 *   7. Display an expiry countdown.
 */

import React, { useEffect, useState, useCallback } from "react";
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import type {
  ShareSnapshot,
  GetShareResponse,
  ShareExpense,
  ShareReceipt,
} from "@/src/types/share";
import {
  decryptReceipt,
  decryptSnapshot,
  importShareKey,
} from "@/src/lib/shareDecryption";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ViewerState =
  | { status: "loading" }
  | { status: "no_key" }
  | { status: "decrypting" }
  | { status: "error"; message: string }
  | { status: "success"; data: ShareSnapshot; key: CryptoKey };

/** The receipt in the lightbox. `url` is an object URL for the decrypted photo. */
type OpenReceipt = { id: string; url: string | null; failed: boolean };

type Props = {
  shareId: string;
  expiresAt: string;
};

// ---------------------------------------------------------------------------
// Colour palette for charts
// ---------------------------------------------------------------------------

const CHART_COLORS = [
  "#4F6BED",
  "#F5A623",
  "#34C759",
  "#FF3B30",
  "#AF52DE",
  "#FF9500",
  "#5AC8FA",
  "#FF2D55",
  "#4CD964",
  "#FFCC00",
  "#007AFF",
  "#FF6B6B",
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ShareViewer({ shareId, expiresAt }: Props) {
  const [state, setState] = useState<ViewerState>({ status: "loading" });
  const [openReceipt, setOpenReceipt] = useState<OpenReceipt | null>(null);
  const [sortField, setSortField] = useState<keyof ShareExpense>("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Load and decrypt on mount
  // ---------------------------------------------------------------------------

  useEffect(() => {
    let cancelled = false;

    async function loadAndDecrypt() {
      // 1. Extract key from URL fragment.
      const fragment = window.location.hash.slice(1); // remove leading #
      const params = new URLSearchParams(fragment);
      const keyB64 = params.get("k");

      if (!keyB64) {
        setState({ status: "no_key" });
        return;
      }

      setState({ status: "decrypting" });

      try {
        // 2. Fetch encrypted snapshot from the API.
        const res = await fetch(`/api/shares/${shareId}`, {
          cache: "no-store",
        });

        if (!res.ok) {
          const errorData = await res.json().catch(() => ({}));
          setState({
            status: "error",
            message:
              (errorData as { error?: string }).error ??
              "Failed to load share data.",
          });
          return;
        }

        const shareData = (await res.json()) as GetShareResponse;

        // 3. Decrypt with the key from the URL fragment.
        const key = await importShareKey(keyB64);
        const snapshot = await decryptSnapshot(
          key,
          shareData.encryptedSnapshot,
          shareData.iv
        );

        if (!cancelled) {
          setState({ status: "success", data: snapshot, key });
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[ShareViewer] Decryption error:", err);
          setState({
            status: "error",
            message:
              "Failed to decrypt the share data. The link may be incomplete or corrupted.",
          });
        }
      }
    }

    void loadAndDecrypt();
    return () => {
      cancelled = true;
    };
  }, [shareId]);

  // ---------------------------------------------------------------------------
  // Receipt photos
  // ---------------------------------------------------------------------------

  const handleOpenReceipt = useCallback(
    async (receipt: ShareReceipt) => {
      if (state.status !== "success") return;
      setOpenReceipt({ id: receipt.id, url: null, failed: false });

      let result: OpenReceipt;
      try {
        const res = await fetch(
          `/api/shares/${shareId}/receipts/${receipt.id}`,
          { cache: "no-store" }
        );
        if (!res.ok) throw new Error(`Receipt request failed (${res.status})`);
        const image = await decryptReceipt(
          state.key,
          receipt,
          await res.arrayBuffer()
        );
        result = {
          id: receipt.id,
          url: URL.createObjectURL(image),
          failed: false,
        };
      } catch (err) {
        console.error("[ShareViewer] Receipt error:", err);
        result = { id: receipt.id, url: null, failed: true };
      }

      // Ignore the photo if the lightbox was closed or moved on meanwhile.
      setOpenReceipt((current) =>
        current?.id === receipt.id && !current.url ? result : current
      );
    },
    [shareId, state]
  );

  const closeReceipt = useCallback(() => setOpenReceipt(null), []);

  // Free the decrypted photo when the lightbox closes or shows another one.
  const openReceiptUrl = openReceipt?.url;
  useEffect(() => {
    if (!openReceiptUrl) return;
    return () => URL.revokeObjectURL(openReceiptUrl);
  }, [openReceiptUrl]);

  const isReceiptOpen = openReceipt !== null;
  useEffect(() => {
    if (!isReceiptOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeReceipt();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isReceiptOpen, closeReceipt]);

  // ---------------------------------------------------------------------------
  // Export handlers
  // ---------------------------------------------------------------------------

  const handleCsvExport = useCallback(() => {
    if (state.status !== "success") return;
    const { expenses } = state.data;

    const headers = [
      "Date",
      "Merchant",
      "Category",
      "Amount",
      "Description",
      "Payment Method",
      "Project/Client",
    ];

    const rows = expenses.map((e) => [
      e.date,
      e.merchant ?? "",
      e.category,
      e.amount.toFixed(2),
      e.description ?? "",
      e.paymentMethod ?? "",
      e.projectClient ?? "",
    ]);

    const csv = [headers, ...rows]
      .map((row) =>
        row
          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
          .join(",")
      )
      .join("\n");

    downloadBlob(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      `summa-ledger-expenses-${state.data.dateRange.from}-to-${state.data.dateRange.to}.csv`
    );
  }, [state]);

  const handlePdfExport = useCallback(async () => {
    if (state.status !== "success") return;
    const { data } = state;

    // Dynamically import jsPDF to keep the initial bundle light.
    const { default: jsPDF } = await import("jspdf");
    const autoTable = (await import("jspdf-autotable")).default;

    const doc = new jsPDF({ orientation: "landscape" });

    // Header
    doc.setFontSize(18);
    doc.setTextColor(79, 107, 237); // primary blue
    doc.text("Summa Ledger — Expense Report", 14, 20);

    doc.setFontSize(10);
    doc.setTextColor(100);
    const dateRangeLabel = `${formatDate(data.dateRange.from)} – ${formatDate(data.dateRange.to)}`;
    doc.text(dateRangeLabel, 14, 28);
    if (data.ownerName) {
      doc.text(`Prepared for: ${data.ownerName}`, 14, 34);
    }
    doc.text(
      `Generated: ${new Date(data.generatedAt).toLocaleString()}`,
      14,
      data.ownerName ? 40 : 34
    );

    // Summary totals
    const summaryY = data.ownerName ? 50 : 44;
    doc.setFontSize(11);
    doc.setTextColor(0);
    doc.text(
      `Total Expenses: ${formatCurrency(data.totals.totalExpenses, data.currency)}   ` +
        `Mileage Deduction: ${formatCurrency(data.totals.totalMileage, data.currency)}`,
      14,
      summaryY
    );

    // Category totals table
    const categoryTableY = summaryY + 8;
    autoTable(doc, {
      startY: categoryTableY,
      head: [["Category", "Expenses", "Total", "% of Total"]],
      body: data.categoryTotals.map((ct) => [
        ct.category,
        ct.expenseCount,
        formatCurrency(ct.totalAmount, data.currency),
        data.totals.totalExpenses > 0
          ? `${((ct.totalAmount / data.totals.totalExpenses) * 100).toFixed(1)}%`
          : "—",
      ]),
      theme: "striped",
      headStyles: { fillColor: [79, 107, 237] },
      margin: { left: 14, right: 14 },
    });

    // Expense detail table
    // jsPDF-autotable attaches lastAutoTable at runtime; cast to access it.
    const afterCategoryY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
    doc.setFontSize(12);
    doc.text("Expense Detail", 14, afterCategoryY);

    autoTable(doc, {
      startY: afterCategoryY + 4,
      head: [["Date", "Merchant", "Category", "Amount", "Notes"]],
      body: data.expenses.map((e) => [
        e.date,
        e.merchant ?? "",
        e.category,
        formatCurrency(e.amount, data.currency),
        e.description ?? "",
      ]),
      theme: "striped",
      headStyles: { fillColor: [79, 107, 237] },
      columnStyles: { 3: { halign: "right" } },
      margin: { left: 14, right: 14 },
    });

    // Footer
    // jsPDF exposes getNumberOfPages via internal; type-cast to access it.
    const pageCount = (doc as unknown as { internal: { getNumberOfPages: () => number } }).internal.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(150);
      doc.text(
        `Shared via Summa Ledger — summaledgerapp.com — Page ${i} of ${pageCount}`,
        doc.internal.pageSize.getWidth() / 2,
        doc.internal.pageSize.getHeight() - 8,
        { align: "center" }
      );
    }

    doc.save(
      `summa-ledger-${data.dateRange.from}-to-${data.dateRange.to}.pdf`
    );
  }, [state]);

  // ---------------------------------------------------------------------------
  // Sort handler
  // ---------------------------------------------------------------------------

  const handleSort = useCallback(
    (field: keyof ShareExpense) => {
      if (field === sortField) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortField(field);
        setSortDir("asc");
      }
    },
    [sortField]
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const expiryDate = new Date(expiresAt);
  const daysUntilExpiry = Math.ceil(
    (expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
  );
  const expiryLabel =
    daysUntilExpiry <= 1
      ? "Expires today"
      : `Expires in ${daysUntilExpiry} days`;

  if (state.status === "loading" || state.status === "decrypting") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="inline-block w-8 h-8 border-4 border-primary-500 border-t-transparent rounded-full animate-spin mb-4" />
          <p className="text-gray-500 text-sm">
            {state.status === "loading" ? "Loading…" : "Decrypting report…"}
          </p>
        </div>
      </div>
    );
  }

  if (state.status === "no_key") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-sm border border-gray-200 p-8 text-center">
          <div className="text-5xl mb-4">🔗</div>
          <h1 className="text-xl font-semibold text-gray-900 mb-2">
            Incomplete share link
          </h1>
          <p className="text-gray-500 text-sm">
            This link appears to be missing the decryption key. Make sure you
            opened the full link — some apps strip URL fragments when forwarding
            links. Ask the sender to reshare the complete link.
          </p>
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-sm border border-gray-200 p-8 text-center">
          <div className="text-5xl mb-4">⚠️</div>
          <h1 className="text-xl font-semibold text-gray-900 mb-2">
            Could not load report
          </h1>
          <p className="text-gray-500 text-sm">{state.message}</p>
        </div>
      </div>
    );
  }

  // status === "success"
  const { data } = state;

  const filteredExpenses = categoryFilter
    ? data.expenses.filter((e) => e.category === categoryFilter)
    : data.expenses;

  const sortedExpenses = [...filteredExpenses].sort((a, b) => {
    const av = a[sortField];
    const bv = b[sortField];
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    const cmp = av < bv ? -1 : av > bv ? 1 : 0;
    return sortDir === "asc" ? cmp : -cmp;
  });

  return (
    <>
      {/* Receipt lightbox */}
      {openReceipt && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Receipt photo"
          onClick={closeReceipt}
        >
          <div
            className="relative max-w-3xl max-h-[90vh] overflow-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {openReceipt.url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={openReceipt.url}
                alt="Receipt"
                className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl"
              />
            ) : (
              <p className="px-12 py-8 text-white text-sm" role="status">
                {openReceipt.failed
                  ? "Could not load this receipt photo. Close it and try again."
                  : "Decrypting receipt…"}
              </p>
            )}
            <button
              autoFocus
              className="absolute top-2 right-2 bg-black/60 hover:bg-black/80 text-white rounded-full w-8 h-8 flex items-center justify-center text-sm transition-colors"
              aria-label="Close receipt"
              onClick={closeReceipt}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <div className="min-h-screen bg-gray-50">
        {/* ---------------------------------------------------------------- */}
        {/* Header                                                            */}
        {/* ---------------------------------------------------------------- */}
        <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-primary-500 font-bold text-lg">
                  Summa Ledger
                </span>
                <span className="text-gray-300">—</span>
                <span className="text-gray-700 font-medium text-lg">
                  {data.label || "Shared Expenses"}
                </span>
              </div>
              <p className="text-xs text-gray-400 mt-0.5">
                {formatDate(data.dateRange.from)} –{" "}
                {formatDate(data.dateRange.to)} ·{" "}
                <span
                  className={
                    daysUntilExpiry <= 2 ? "text-amber-600" : "text-gray-400"
                  }
                >
                  {expiryLabel}
                </span>
              </p>
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleCsvExport}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                <svg
                  className="w-4 h-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                  />
                </svg>
                CSV
              </button>
              <button
                onClick={() => { void handlePdfExport(); }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-primary-500 rounded-lg hover:bg-primary-600 transition-colors"
              >
                <svg
                  className="w-4 h-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                  />
                </svg>
                PDF
              </button>
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors print:hidden"
              >
                Print
              </button>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
          {/* -------------------------------------------------------------- */}
          {/* Summary cards                                                    */}
          {/* -------------------------------------------------------------- */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <SummaryCard
              label="Total Expenses"
              value={formatCurrency(data.totals.totalExpenses, data.currency)}
              sub={`${data.totals.expenseCount} entries`}
            />
            <SummaryCard
              label="Mileage Deduction"
              value={formatCurrency(data.totals.totalMileage, data.currency)}
              sub={`${data.totals.mileageCount} trips`}
            />
            <SummaryCard
              label="Categories"
              value={String(data.categoryTotals.length)}
              sub="expense categories"
            />
          </div>

          {/* -------------------------------------------------------------- */}
          {/* Charts                                                           */}
          {/* -------------------------------------------------------------- */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Category pie chart */}
            <div className="bg-white rounded-2xl border border-gray-200 p-6">
              <h2 className="text-sm font-semibold text-gray-700 mb-4">
                Spending by Category
              </h2>
              <ResponsiveContainer width="100%" height={280}>
                <PieChart>
                  <Pie
                    data={data.categoryTotals}
                    dataKey="totalAmount"
                    nameKey="category"
                    cx="50%"
                    cy="50%"
                    outerRadius={100}
                    label={({ category, percent }) =>
                      `${category} ${((percent ?? 0) * 100).toFixed(0)}%`
                    }
                    labelLine={false}
                  >
                    {data.categoryTotals.map((_, i) => (
                      <Cell
                        key={`cell-${i}`}
                        fill={CHART_COLORS[i % CHART_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(val: number) =>
                      formatCurrency(val, data.currency)
                    }
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>

            {/* Category bar chart */}
            <div className="bg-white rounded-2xl border border-gray-200 p-6">
              <h2 className="text-sm font-semibold text-gray-700 mb-4">
                Category Totals
              </h2>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart
                  data={[...data.categoryTotals].sort(
                    (a, b) => b.totalAmount - a.totalAmount
                  )}
                  margin={{ top: 4, right: 8, left: 8, bottom: 60 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis
                    dataKey="category"
                    tick={{ fontSize: 11 }}
                    angle={-40}
                    textAnchor="end"
                    interval={0}
                  />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    tickFormatter={(v: number) =>
                      new Intl.NumberFormat("en-US", {
                        style: "currency",
                        currency: data.currency,
                        notation: "compact",
                      }).format(v)
                    }
                  />
                  <Tooltip
                    formatter={(val: number) =>
                      formatCurrency(val, data.currency)
                    }
                  />
                  <Bar dataKey="totalAmount" fill="#4F6BED" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* -------------------------------------------------------------- */}
          {/* Category breakdown table                                         */}
          {/* -------------------------------------------------------------- */}
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h2 className="text-sm font-semibold text-gray-700">
                Category Breakdown
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wider">
                    <th className="px-6 py-3 text-left">Category</th>
                    <th className="px-6 py-3 text-right">Expenses</th>
                    <th className="px-6 py-3 text-right">Total</th>
                    <th className="px-6 py-3 text-right">% of Total</th>
                    <th className="px-6 py-3 text-left" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.categoryTotals
                    .slice()
                    .sort((a, b) => b.totalAmount - a.totalAmount)
                    .map((ct) => (
                      <tr
                        key={ct.category}
                        className={`hover:bg-gray-50 cursor-pointer transition-colors ${
                          categoryFilter === ct.category ? "bg-primary-50" : ""
                        }`}
                        onClick={() =>
                          setCategoryFilter(
                            categoryFilter === ct.category ? null : ct.category
                          )
                        }
                      >
                        <td className="px-6 py-3 font-medium text-gray-900">
                          {ct.category}
                        </td>
                        <td className="px-6 py-3 text-right text-gray-600">
                          {ct.expenseCount}
                        </td>
                        <td className="px-6 py-3 text-right font-medium text-gray-900">
                          {formatCurrency(ct.totalAmount, data.currency)}
                        </td>
                        <td className="px-6 py-3 text-right text-gray-600">
                          {data.totals.totalExpenses > 0
                            ? `${(
                                (ct.totalAmount /
                                  data.totals.totalExpenses) *
                                100
                              ).toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="px-6 py-3 text-right text-xs text-primary-500">
                          {categoryFilter === ct.category
                            ? "Clear filter"
                            : "Filter"}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* -------------------------------------------------------------- */}
          {/* Expense detail table                                             */}
          {/* -------------------------------------------------------------- */}
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-700">
                Expense Detail
                {categoryFilter && (
                  <span className="ml-2 px-2 py-0.5 bg-primary-100 text-primary-700 rounded-full text-xs font-medium">
                    {categoryFilter}
                    <button
                      className="ml-1 hover:text-primary-900"
                      onClick={() => setCategoryFilter(null)}
                    >
                      ×
                    </button>
                  </span>
                )}
              </h2>
              <span className="text-xs text-gray-400">
                {sortedExpenses.length} of {data.expenses.length} expenses
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wider">
                    {(
                      [
                        ["date", "Date"],
                        ["merchant", "Merchant"],
                        ["category", "Category"],
                        ["amount", "Amount"],
                      ] as [keyof ShareExpense, string][]
                    ).map(([field, label]) => (
                      <th
                        key={field}
                        className={`px-4 py-3 cursor-pointer hover:bg-gray-100 transition-colors select-none ${
                          field === "amount" ? "text-right" : "text-left"
                        }`}
                        onClick={() => handleSort(field)}
                      >
                        {label}
                        {sortField === field && (
                          <span className="ml-1">
                            {sortDir === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                    ))}
                    <th className="px-4 py-3 text-left">Notes</th>
                    <th className="px-4 py-3 text-center">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {sortedExpenses.map((exp, idx) => (
                    <tr
                      key={exp.id ?? idx}
                      className="hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                        {formatDate(exp.date)}
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-900 max-w-[160px] truncate">
                        {exp.merchant ?? (
                          <span className="text-gray-400 italic">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        <span className="inline-block px-2 py-0.5 bg-gray-100 rounded-full text-xs">
                          {exp.category}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-gray-900 tabular-nums">
                        {formatCurrency(exp.amount, data.currency)}
                      </td>
                      <td className="px-4 py-3 text-gray-500 max-w-[200px] truncate text-xs">
                        {exp.description ?? ""}
                      </td>
                      <td className="px-4 py-3 text-center">
                        {exp.receipts.length > 0 ? (
                          <span className="inline-flex gap-2">
                            {exp.receipts.map((receipt, i) => (
                              <button
                                key={receipt.id}
                                className="text-xs font-medium text-primary-500 hover:underline whitespace-nowrap"
                                aria-label={`View receipt ${i + 1} for ${exp.merchant ?? exp.category}`}
                                onClick={() => void handleOpenReceipt(receipt)}
                              >
                                {exp.receipts.length > 1
                                  ? `View ${i + 1}`
                                  : "View"}
                              </button>
                            ))}
                          </span>
                        ) : (
                          <span className="text-gray-200">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mileage table */}
          {data.mileage.length > 0 && (
            <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100">
                <h2 className="text-sm font-semibold text-gray-700">
                  Mileage Log
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wider">
                      <th className="px-4 py-3 text-left">Date</th>
                      <th className="px-4 py-3 text-left">Purpose</th>
                      <th className="px-4 py-3 text-left">From / To</th>
                      <th className="px-4 py-3 text-right">Miles</th>
                      <th className="px-4 py-3 text-right">Rate</th>
                      <th className="px-4 py-3 text-right">Deduction</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.mileage.map((m, idx) => (
                      <tr key={idx} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                          {formatDate(m.date)}
                        </td>
                        <td className="px-4 py-3 text-gray-900">{m.purpose}</td>
                        <td className="px-4 py-3 text-gray-500 text-xs">
                          {m.startLocation && m.endLocation
                            ? `${m.startLocation} → ${m.endLocation}`
                            : m.startLocation || m.endLocation || "—"}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-900 tabular-nums">
                          {m.miles.toFixed(1)}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-500 tabular-nums">
                          ${m.rate.toFixed(3)}
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-gray-900 tabular-nums">
                          {formatCurrency(m.amount, data.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>

        {/* ------------------------------------------------------------------ */}
        {/* Footer                                                              */}
        {/* ------------------------------------------------------------------ */}
        <footer className="border-t border-gray-200 mt-12 py-6">
          <p className="text-center text-xs text-gray-400">
            Shared via{" "}
            <a
              href={
                process.env.NEXT_PUBLIC_BASE_URL ?? "https://summaledgerapp.com"
              }
              className="text-primary-500 hover:underline"
            >
              Summa Ledger
            </a>{" "}
            · This report is encrypted end-to-end. Summa Ledger cannot read the
            contents.
          </p>
        </footer>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function SummaryCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border p-4 bg-white border-gray-200">
      <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">
        {label}
      </p>
      <p className="text-2xl font-bold tabular-nums text-gray-900">{value}</p>
      <p className="text-xs text-gray-400 mt-0.5">{sub}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function formatCurrency(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function formatDate(isoDate: string): string {
  try {
    const [year, month, day] = isoDate.split("-").map(Number);
    return new Date(year, month - 1, day).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return isoDate;
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
