import React, { useState, useMemo } from 'react';
import { Package, Printer, Calendar, Search, Coffee, DollarSign, Layers, CreditCard, Banknote, Clock, RotateCcw } from 'lucide-react';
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
    const rawStartTime = activeShift ? new Date(activeShift.created_at || activeShift.started_at).getTime() : new Date(todayStr).getTime();
    const resetStartTime = activeShift?.last_reset_at ? new Date(activeShift.last_reset_at).getTime() : 0;
    const shiftStart = filterMode === 'CURRENT_SHIFT' ? Math.max(rawStartTime, resetStartTime) : new Date(todayStr).getTime();

    const allInvoices = dbService.getInvoices(true);
    const invoiceTypeMap = new Map<string, string>();
    allInvoices.forEach(inv => {
      if (inv && inv.id) {
        const status = String(inv.invoice_status || '').toUpperCase().trim();
        if (status === 'OPEN' || status === 'DRAFT') {
          invoiceTypeMap.set(inv.id, 'OPEN');
        } else if (inv.payment_type === 'CREDIT') {
          invoiceTypeMap.set(inv.id, 'CREDIT');
        } else {
          invoiceTypeMap.set(inv.id, 'CASH');
        }
      }
    });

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
          invoiceTypeMap.set(inv.id, 'OPEN');
        }
      }
    });

    const shiftItems: InvoiceItem[] = [];
    relevantInvoiceIds.forEach(invId => {
      const invItems = dbService.getInvoiceItems(invId);
      shiftItems.push(...invItems);
    });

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

    const salesMap: Record<string, { 
      displayName: string; 
      cashCount: number; 
      cashRev: number; 
      creditCount: number; 
      creditRev: number; 
      openCount: number; 
      openRev: number; 
    }> = {};

    shiftItems.forEach(item => {
      const resolvedName = item.product_name_ar || productMap.get(item.product_id) || item.product_id || 'صنف';
      const cleanName = resolvedName.trim();
      const normKey = normalizeProductName(cleanName);
      const qty = item.quantity || 1;
      const price = item.unit_price || 0;
      const rev = item.total_price !== undefined ? item.total_price : (price * qty);
      const invType = invoiceTypeMap.get(item.invoice_id) || 'CASH';

      if (!salesMap[normKey]) {
        salesMap[normKey] = { displayName: cleanName, cashCount: 0, cashRev: 0, creditCount: 0, creditRev: 0, openCount: 0, openRev: 0 };
      }

      if (invType === 'OPEN') {
        salesMap[normKey].openCount += qty;
        salesMap[normKey].openRev += rev;
      } else if (invType === 'CREDIT') {
        salesMap[normKey].creditCount += qty;
        salesMap[normKey].creditRev += rev;
      } else {
        salesMap[normKey].cashCount += qty;
        salesMap[normKey].cashRev += rev;
      }

      if (cleanName.length > salesMap[normKey].displayName.length) {
        salesMap[normKey].displayName = cleanName;
      }
    });

    const corrections = dbService.getShiftQtyOffsets();
    const allNormKeys = new Set([...Object.keys(salesMap), ...Object.keys(corrections).map(k => normalizeProductName(k))]);

    return Array.from(allNormKeys).map(normKey => {
      const data = salesMap[normKey] || { displayName: normKey, cashCount: 0, cashRev: 0, creditCount: 0, creditRev: 0, openCount: 0, openRev: 0 };
      const rawOffsetKey = Object.keys(corrections).find(k => normalizeProductName(k) === normKey);
      const offsetVal = rawOffsetKey !== undefined ? corrections[rawOffsetKey] : 0;

      let finalCashCount = data.cashCount;
      let finalCashRev = data.cashRev;
      let finalCreditCount = data.creditCount;
      let finalCreditRev = data.creditRev;
      let finalOpenCount = data.openCount;
      let finalOpenRev = data.openRev;

      if (offsetVal !== 0) {
        finalCashCount = Math.max(0, finalCashCount + offsetVal);
        const avgPrice = data.cashCount > 0 ? (data.cashRev / data.cashCount) : 20;
        finalCashRev = Math.max(0, finalCashCount * avgPrice);
      }

      const totalCount = finalCashCount + finalCreditCount + finalOpenCount;
      const totalRev = finalCashRev + finalCreditRev + finalOpenRev;
      const avgUnitPrice = totalCount > 0 ? (totalRev / totalCount) : 0;

      return {
        name: data.displayName || normKey,
        cashCount: finalCashCount,
        cashRev: Math.round(finalCashRev * 100) / 100,
        creditCount: finalCreditCount,
        creditRev: Math.round(finalCreditRev * 100) / 100,
        openCount: finalOpenCount,
        openRev: Math.round(finalOpenRev * 100) / 100,
        totalCount,
        price: Math.round(avgUnitPrice * 100) / 100,
        totalRevenue: Math.round(totalRev * 100) / 100
      };
    }).filter(item => {
      if (!searchQuery.trim()) return true;
      return item.name.toLowerCase().includes(searchQuery.toLowerCase());
    });
  }, [activeShift, todayStr, filterMode, searchQuery]);

  const totalCashUnits = shiftProductsList.reduce((sum, item) => sum + item.cashCount, 0);
  const totalCashRevenue = shiftProductsList.reduce((sum, item) => sum + item.cashRev, 0);
  const totalCreditUnits = shiftProductsList.reduce((sum, item) => sum + item.creditCount, 0);
  const totalCreditRevenue = shiftProductsList.reduce((sum, item) => sum + item.creditRev, 0);
  const totalOpenUnits = shiftProductsList.reduce((sum, item) => sum + item.openCount, 0);
  const totalOpenRevenue = shiftProductsList.reduce((sum, item) => sum + item.openRev, 0);
  const totalUnits = totalCashUnits + totalCreditUnits + totalOpenUnits;
  const totalRevenueSum = totalCashRevenue + totalCreditRevenue + totalOpenRevenue;

  const handlePrint = () => {
    window.print();
  };

  const handleResetReport = () => {
    dbService.resetActiveShiftReport();
    onShowSuccessAlert('تم تصفير تقرير الوردية الحالية وبدء وردية جديدة بنجاح! 🔄');
    setTimeout(() => {
      window.location.reload();
    }, 800);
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
              تقرير أصناف الوردية (كاش، آجل، معلق)
            </h2>
            <p className="text-xs text-gray-400 font-medium">
              تصنيف دقيق لأصناف الكاش والآجل والفواتير المفتوحة (المعلقة) بالأسعار الفعلية لكل فاتورة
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
            onClick={handleResetReport}
            className="px-4 py-2.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-xl transition-all cursor-pointer flex items-center gap-2 text-xs font-black"
            title="تصفير تقرير الوردية الحالية وبدء وردية جديدة بنظافة"
          >
            <RotateCcw className="w-4 h-4" />
            <span>بدء وردية جديدة (تصفير)</span>
          </button>

          <button
            onClick={handlePrint}
            className="px-4 py-2.5 bg-gold-500/10 hover:bg-gold-500/20 text-gold-400 border border-gold-500/30 rounded-xl transition-all cursor-pointer flex items-center gap-2 text-xs font-black"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة التقرير</span>
          </button>
        </div>
      </div>

      {/* Summary Cards (Cash vs Credit vs Open) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
              <Banknote className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 block">أصناف الكاش</span>
              <span className="text-xs font-black text-emerald-400 font-mono">{totalCashUnits} قط ({totalCashRevenue.toLocaleString('ar-EG')} ج)</span>
            </div>
          </div>
        </div>

        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 block">أصناف الآجل</span>
              <span className="text-xs font-black text-amber-400 font-mono">{totalCreditUnits} قط ({totalCreditRevenue.toLocaleString('ar-EG')} ج)</span>
            </div>
          </div>
        </div>

        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-400 shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 block">أصناف المعلق (المفتوح)</span>
              <span className="text-xs font-black text-purple-400 font-mono">{totalOpenUnits} قط ({totalOpenRevenue.toLocaleString('ar-EG')} ج)</span>
            </div>
          </div>
        </div>

        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 block">إجمالي الوحدات</span>
              <span className="text-xs font-black text-blue-400 font-mono">{totalUnits} قطعة</span>
            </div>
          </div>
        </div>

        <div className="bg-luxury-card border border-luxury-border rounded-2xl p-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gold-500/20 border border-gold-500/40 flex items-center justify-center text-gold-400 shrink-0">
              <DollarSign className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 block">إجمالي الإيرادات</span>
              <span className="text-xs font-black text-gold-400 font-mono">{totalRevenueSum.toLocaleString('ar-EG')} ج.م</span>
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
                <th className="py-4 px-3">م</th>
                <th className="py-4 px-3">اسم الصنف</th>
                <th className="py-4 px-3 text-center text-emerald-400">كاش</th>
                <th className="py-4 px-3 text-center text-emerald-400">إيراد كاش</th>
                <th className="py-4 px-3 text-center text-amber-400">آجل</th>
                <th className="py-4 px-3 text-center text-amber-400">إيراد آجل</th>
                <th className="py-4 px-3 text-center text-purple-400">معلق</th>
                <th className="py-4 px-3 text-center text-purple-400">إيراد معلق</th>
                <th className="py-4 px-3 text-center">الإجمالي</th>
                <th className="py-4 px-3 text-left text-gold-400">الإيراد الكلي</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-900 text-xs font-medium text-gray-200">
              {shiftProductsList.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-gray-500 font-medium">
                    ✨ لا توجد أصناف أو مبيعات مسجلة في هذه الفترة.
                  </td>
                </tr>
              ) : (
                shiftProductsList.map((item, idx) => (
                  <tr key={idx} className="hover:bg-gray-900/40 transition-colors">
                    <td className="py-4 px-3 font-mono text-gray-500">{idx + 1}</td>
                    <td className="py-4 px-3 font-black text-white text-sm">{item.name}</td>
                    <td className="py-4 px-3 text-center">
                      <span className="px-2 py-1 rounded-lg bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 font-black font-mono text-xs">
                        {item.cashCount}
                      </span>
                    </td>
                    <td className="py-4 px-3 text-center font-mono font-bold text-emerald-400">
                      {item.cashRev.toLocaleString('ar-EG')} ج
                    </td>
                    <td className="py-4 px-3 text-center">
                      <span className="px-2 py-1 rounded-lg bg-amber-950/60 border border-amber-800/60 text-amber-300 font-black font-mono text-xs">
                        {item.creditCount}
                      </span>
                    </td>
                    <td className="py-4 px-3 text-center font-mono font-bold text-amber-400">
                      {item.creditRev.toLocaleString('ar-EG')} ج
                    </td>
                    <td className="py-4 px-3 text-center">
                      <span className="px-2 py-1 rounded-lg bg-purple-950/60 border border-purple-800/60 text-purple-300 font-black font-mono text-xs">
                        {item.openCount}
                      </span>
                    </td>
                    <td className="py-4 px-3 text-center font-mono font-bold text-purple-400">
                      {item.openRev.toLocaleString('ar-EG')} ج
                    </td>
                    <td className="py-4 px-3 text-center font-mono font-black text-blue-300">
                      {item.totalCount} قط
                    </td>
                    <td className="py-4 px-3 text-left font-mono font-black text-gold-400">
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
