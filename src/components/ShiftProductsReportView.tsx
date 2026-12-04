import React, { useState, useMemo } from 'react';
import { Package, Printer, Calendar, Search, Coffee, DollarSign, Layers } from 'lucide-react';
import { dbService } from '../dbService';
import { Invoice, InvoiceItem, Shift } from '../types';

interface ShiftProductsReportViewProps {
  onShowSuccessAlert: (msg: string) => void;
  onShowWarningAlert: (msg: string) => void;
}

export default function ShiftProductsReportView({
  onShowSuccessAlert,
  onShowWarningAlert
}: ShiftProductsReportViewProps) {
  const [activeShift] = useState<Shift | null>(() => dbService.getActiveShift());
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'CURRENT_SHIFT' | 'TODAY'>('CURRENT_SHIFT');

  const todayStr = new Date().toISOString().split('T')[0];

  const shiftProductsList = useMemo(() => {
    const rawStartTime = activeShift ? new Date(activeShift.created_at).getTime() : new Date(todayStr).getTime();
    const resetStartTime = activeShift?.last_reset_at ? new Date(activeShift.last_reset_at).getTime() : 0;
    const shiftStart = filterMode === 'CURRENT_SHIFT' ? Math.max(rawStartTime, resetStartTime) : new Date(todayStr).getTime();

    const allInvoices = dbService.getInvoices(true);
    const relevantInvoices = allInvoices.filter(inv => {
      if (!inv || inv.invoice_status === 'CANCELLED') return false;
      const invTime = new Date(inv.invoice_date || inv.created_at || 0).getTime();
      return invTime >= shiftStart;
    });

    const relevantInvoiceIds = new Set(relevantInvoices.map(inv => inv.id));

    // Also include open invoices created during this period
    const openInvoicesList = dbService.getOpenInvoices();
    openInvoicesList.forEach(inv => {
      if (inv && inv.id) {
        const invTime = new Date(inv.invoice_date || inv.created_at || 0).getTime();
        if (invTime >= shiftStart) {
          relevantInvoiceIds.add(inv.id);
        }
      }
    });

    const allInvoiceItems = dbService.getInvoiceItems();
    const shiftItems = allInvoiceItems.filter(item => item && relevantInvoiceIds.has(item.invoice_id));

    const products = dbService.getProducts();
    const productMap = new Map<string, string>();
    products.forEach(p => {
      if (p && p.id && p.name_ar) productMap.set(p.id, p.name_ar);
    });

    const normalizeProductName = (str: string): string => {
      if (!str) return 'صنف';
      return str
        .trim()
        .replace(/[أإآا]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/\s+/g, ' ');
    };

    const salesMap: Record<string, { displayName: string; count: number; unitPrice: number; totalRevenue: number }> = {};
    shiftItems.forEach(item => {
      const resolvedName = item.product_name_ar || productMap.get(item.product_id) || item.product_id || 'صنف';
      const cleanName = resolvedName.trim();
      const normKey = normalizeProductName(cleanName);
      const qty = item.quantity || 1;
      const price = item.unit_price || 0;
      const rev = item.total_price !== undefined ? item.total_price : (price * qty);

      if (!salesMap[normKey]) {
        salesMap[normKey] = { displayName: cleanName, count: 0, unitPrice: price, totalRevenue: 0 };
      }
      salesMap[normKey].count += qty;
      salesMap[normKey].totalRevenue += rev;
      if (price > 0) salesMap[normKey].unitPrice = price;
      if (cleanName.length > salesMap[normKey].displayName.length) {
        salesMap[normKey].displayName = cleanName;
      }
    });

    const corrections = dbService.getShiftQtyOffsets();
    const allNormKeys = new Set([...Object.keys(salesMap), ...Object.keys(corrections).map(k => normalizeProductName(k))]);

    return Array.from(allNormKeys).map(normKey => {
      const data = salesMap[normKey] || { displayName: normKey, count: 0, unitPrice: 0, totalRevenue: 0 };
      const rawOffsetKey = Object.keys(corrections).find(k => normalizeProductName(k) === normKey);
      const offsetVal = rawOffsetKey !== undefined ? corrections[rawOffsetKey] : 0;

      const finalCount = Math.max(0, data.count + offsetVal);
      const unitPrice = data.unitPrice || (data.count > 0 ? data.totalRevenue / data.count : 0);
      const finalRevenue = Math.max(0, data.totalRevenue + (offsetVal * unitPrice));

      return {
        name: data.displayName || normKey,
        quantity: finalCount,
        price: unitPrice,
        totalRevenue: Math.round(finalRevenue * 100) / 100
      };
    }).filter(item => {
      if (!searchQuery.trim()) return true;
      return item.name.toLowerCase().includes(searchQuery.toLowerCase());
    });
  }, [activeShift, todayStr, filterMode, searchQuery]);

  const totalUnits = shiftProductsList.reduce((sum, item) => sum + item.quantity, 0);
  const totalRevenueSum = shiftProductsList.reduce((sum, item) => sum + item.totalRevenue, 0);

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="space-y-6 animate-fade-in" dir="rtl">
      {/* Header & Controls */}
      <div className="bg-luxury-card border border-luxury-border rounded-3xl p-6 shadow-xl flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-gold-500/20 to-amber-500/10 border border-gold-500/40 flex items-center justify-center text-gold-400 shadow-inner">
            <Package className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              تقرير أصناف الوردية (الصنف، الكمية، السعر)
            </h2>
            <p className="text-xs text-gray-400 font-medium">
              شاشة مستقلة لعرض الكميات الفعلية والأسعار وإجمالي المبيعات للأصناف
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex bg-black/60 p-1 border border-gray-800 rounded-2xl">
            <button
              onClick={() => setFilterMode('CURRENT_SHIFT')}
              className={`px-4 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
                filterMode === 'CURRENT_SHIFT' ? 'bg-gold-500 text-black shadow-md' : 'text-gray-400 hover:text-white'
              }`}
            >
              الوردية الحالية
            </button>
            <button
              onClick={() => setFilterMode('TODAY')}
              className={`px-4 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
                filterMode === 'TODAY' ? 'bg-gold-500 text-black shadow-md' : 'text-gray-400 hover:text-white'
              }`}
            >
              اليوم بالكامل
            </button>
          </div>

          <button
            onClick={handlePrint}
            className="px-4 py-2.5 bg-gold-500/10 hover:bg-gold-500/20 text-gold-400 border border-gold-500/30 rounded-xl transition-all cursor-pointer flex items-center gap-2 text-xs font-black"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة التقرير</span>
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-4 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold text-gray-400 block">إجمالي الوحدات التي خرجت</span>
              <span className="text-lg font-black text-emerald-400 font-mono">{totalUnits} قطعة</span>
            </div>
          </div>
        </div>

        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-4 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gold-500/20 border border-gold-500/40 flex items-center justify-center text-gold-400">
              <DollarSign className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold text-gray-400 block">إجمالي مبيعات الأصناف</span>
              <span className="text-lg font-black text-gold-400 font-mono">{totalRevenueSum.toLocaleString('ar-EG')} ج.م</span>
            </div>
          </div>
        </div>
      </div>

      {/* Search Filter Bar */}
      <div className="bg-luxury-card border border-luxury-border rounded-2xl p-4 flex items-center gap-3 shadow-md">
        <Search className="w-5 h-5 text-gray-400 shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="بحث عن صنف بالاسم..."
          className="w-full bg-transparent text-white text-xs font-bold focus:outline-none placeholder-gray-500"
        />
      </div>

      {/* Products Table */}
      <div className="bg-luxury-card border border-luxury-border rounded-3xl shadow-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="bg-black/40 border-b border-gray-800 text-[11px] font-black text-gray-400 uppercase tracking-wider">
                <th className="py-4 px-5">م</th>
                <th className="py-4 px-5">اسم الصنف</th>
                <th className="py-4 px-5 text-center">الكمية (التي خرجت)</th>
                <th className="py-4 px-5 text-center">السعر (سعر الوحدة)</th>
                <th className="py-4 px-5 text-left">إجمالي الإيراد</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-900 text-xs font-medium text-gray-200">
              {shiftProductsList.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-gray-500 font-medium">
                    ✨ لا توجد أصناف أو مبيعات مسجلة في هذه الفترة.
                  </td>
                </tr>
              ) : (
                shiftProductsList.map((item, idx) => (
                  <tr key={idx} className="hover:bg-gray-900/40 transition-colors">
                    <td className="py-4 px-5 font-mono text-gray-500">{idx + 1}</td>
                    <td className="py-4 px-5 font-black text-white text-sm">{item.name}</td>
                    <td className="py-4 px-5 text-center">
                      <span className="px-3 py-1 rounded-xl bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 font-black font-mono text-xs">
                        {item.quantity} وحدة
                      </span>
                    </td>
                    <td className="py-4 px-5 text-center font-mono font-bold text-gold-400">
                      {item.price.toLocaleString('ar-EG')} ج.م
                    </td>
                    <td className="py-4 px-5 text-left font-mono font-black text-white">
                      {item.totalRevenue.toLocaleString('ar-EG')} ج.م
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
