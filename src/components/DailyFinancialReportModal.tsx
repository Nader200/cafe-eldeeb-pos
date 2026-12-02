import React from 'react';
import { X, Printer, TrendingUp, TrendingDown, DollarSign, Award, CheckCircle2, FileText, Calendar, Users, Home, PiggyBank } from 'lucide-react';
import { DailyFinancialReport } from '../types';

interface DailyFinancialReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  report: DailyFinancialReport | null;
}

export default function DailyFinancialReportModal({
  isOpen,
  onClose,
  report
}: DailyFinancialReportModalProps) {
  if (!isOpen || !report) return null;

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-fade-in overflow-y-auto" dir="rtl">
      <div className="w-full max-w-2xl bg-[#0e0e0e] border border-gold-500/40 rounded-3xl p-6 shadow-[0_0_60px_rgba(212,175,55,0.2)] relative my-auto print:bg-white print:text-black print:border-none print:shadow-none">
        
        {/* Header (Hidden on Print if needed) */}
        <div className="flex items-center justify-between pb-4 mb-6 border-b border-gray-800 print:border-gray-300">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-gold-500/20 to-amber-500/10 border border-gold-500/40 flex items-center justify-center">
              <Award className="w-6 h-6 text-gold-400 print:text-amber-600" />
            </div>
            <div>
              <h2 className="text-lg font-black text-white print:text-black flex items-center gap-2">
                التقرير المالي التلقائي (بعد إغلاق وردية المساء)
              </h2>
              <p className="text-xs text-gray-400 font-bold flex items-center gap-1.5 mt-0.5">
                <Calendar className="w-3.5 h-3.5 text-gold-500" />
                تاريخ اليوم: <span className="font-mono text-gold-400 print:text-amber-700">{report.business_date}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <button
              onClick={handlePrint}
              className="p-2.5 bg-gold-500/10 hover:bg-gold-500/20 text-gold-400 border border-gold-500/30 rounded-xl transition-all cursor-pointer flex items-center gap-1.5 text-xs font-bold"
              title="طباعة التقرير"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة</span>
            </button>
            <button
              onClick={onClose}
              className="p-2.5 text-gray-400 hover:text-white rounded-xl hover:bg-gray-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Report Content Container */}
        <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1 print:max-h-none print:overflow-visible">
          
          {/* 1. Total Daily Sales */}
          <div className="bg-gradient-to-r from-emerald-950/40 via-gray-900/60 to-emerald-950/30 border border-emerald-500/30 rounded-2xl p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                <TrendingUp className="w-5 h-5" />
              </div>
              <div>
                <span className="text-xs font-bold text-gray-400 block">إجمالي مبيعات اليوم</span>
                <span className="text-[11px] text-gray-300 font-medium">نقدي: {report.cash_sales} ج.م | آجل: {report.credit_sales} ج.م</span>
              </div>
            </div>
            <span className="text-xl font-black text-emerald-400 font-mono">{report.total_sales.toLocaleString('ar-EG')} ج.م</span>
          </div>

          {/* 2. Total Expenses & Breakdown */}
          <div className="bg-gray-900/60 border border-gray-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-gray-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400">
                  <TrendingDown className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">إجمالي المنصرف (المصروفات التشغيلية)</span>
                  <span className="text-[10px] text-gray-400">مع بيان توضيحي فيما تم صرفه</span>
                </div>
              </div>
              <span className="text-base font-black text-rose-400 font-mono">-{report.total_expenses.toLocaleString('ar-EG')} ج.م</span>
            </div>

            {report.expenses_breakdown.length > 0 ? (
              <div className="space-y-1.5 pt-1">
                {report.expenses_breakdown.map((exp, idx) => (
                  <div key={idx} className="bg-black/40 border border-gray-800/80 rounded-xl px-3 py-2 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-lg bg-rose-950/60 text-rose-300 text-[10px] font-bold border border-rose-800/40">
                        {exp.category}
                      </span>
                      <span className="text-gray-300 font-medium">{exp.notes}</span>
                    </div>
                    <span className="font-black text-rose-300 font-mono">{exp.amount} ج.م</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-500 text-center py-2 font-medium">لا توجد مصروفات مسجلة اليوم.</p>
            )}
          </div>

          {/* 3. Total Wages (Day-to-day employee salaries / advances / wages) */}
          <div className="bg-gray-900/60 border border-gray-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-gray-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
                  <Users className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">إجمالي اليوميات (مرتبات ومستحقات الموظفين)</span>
                  <span className="text-[10px] text-gray-400">سلف ومرتبات ويوميات العمل</span>
                </div>
              </div>
              <span className="text-base font-black text-amber-400 font-mono">-{report.total_wages.toLocaleString('ar-EG')} ج.م</span>
            </div>

            {report.wages_breakdown.length > 0 ? (
              <div className="space-y-1.5 pt-1">
                {report.wages_breakdown.map((w, idx) => (
                  <div key={idx} className="bg-black/40 border border-gray-800/80 rounded-xl px-3 py-2 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-lg bg-amber-950/60 text-amber-300 text-[10px] font-bold border border-amber-800/40">
                        {w.employee_name} ({w.type})
                      </span>
                      <span className="text-gray-300 font-medium">{w.notes || 'تسوية يومية'}</span>
                    </div>
                    <span className="font-black text-amber-300 font-mono">{w.amount} ج.م</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-500 text-center py-2 font-medium">لا توجد حركات يوميات مسجلة اليوم.</p>
            )}
          </div>

          {/* 4 & 5. Rent & Gamia */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Rent */}
            <div className="bg-gray-900/60 border border-gray-800 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-gray-800">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
                    <Home className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-white">الايجار (Rent Box)</span>
                </div>
                <span className="text-sm font-black text-blue-400 font-mono">{report.rent_amount.toLocaleString('ar-EG')} ج.م</span>
              </div>
              {report.rent_breakdown.length > 0 ? (
                <div className="space-y-1 pt-1">
                  {report.rent_breakdown.map((r, idx) => (
                    <div key={idx} className="text-[11px] text-gray-400 flex justify-between">
                      <span>{r.notes}</span>
                      <span className="font-mono text-gray-300">{r.amount} ج.م</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-gray-500">لا توجد حركات إيجار اليوم.</p>
              )}
            </div>

            {/* Gamia */}
            <div className="bg-gray-900/60 border border-gray-800 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-gray-800">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-400">
                    <PiggyBank className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-white">الجمعية (Gamia Box)</span>
                </div>
                <span className="text-sm font-black text-purple-400 font-mono">{report.gamia_amount.toLocaleString('ar-EG')} ج.م</span>
              </div>
              {report.gamia_breakdown.length > 0 ? (
                <div className="space-y-1 pt-1">
                  {report.gamia_breakdown.map((g, idx) => (
                    <div key={idx} className="text-[11px] text-gray-400 flex justify-between">
                      <span>{g.notes}</span>
                      <span className="font-mono text-gray-300">{g.amount} ج.م</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-gray-500">لا توجد حركات جمعية اليوم.</p>
              )}
            </div>
          </div>

          {/* 6. Total Remaining Net Balance */}
          <div className="bg-gradient-to-r from-gold-950/40 via-amber-950/40 to-gold-950/50 border border-gold-500/50 rounded-2xl p-5 flex items-center justify-between shadow-[0_0_30px_rgba(212,175,55,0.15)]">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gold-500/20 border border-gold-500/50 flex items-center justify-center text-gold-400">
                <DollarSign className="w-6 h-6" />
              </div>
              <div>
                <span className="text-sm font-black text-gold-300 block">إجمالي الباقي (صافي العائد والسيولة المتبقية)</span>
                <span className="text-[11px] text-gray-400">المبيعات - (المصروفات + اليوميات + الإيجار + الجمعية)</span>
              </div>
            </div>
            <span className={`text-2xl font-black font-mono ${report.total_remaining >= 0 ? 'text-gold-400' : 'text-rose-400'}`}>
              {report.total_remaining.toLocaleString('ar-EG')} ج.م
            </span>
          </div>

        </div>

        {/* Footer Close Button */}
        <div className="mt-6 pt-4 border-t border-gray-800 print:hidden flex justify-end">
          <button
            onClick={onClose}
            className="px-6 py-3 bg-gradient-to-r from-gold-600 to-amber-500 hover:from-gold-500 hover:to-gold-400 text-black font-black text-xs rounded-2xl shadow-[0_0_15px_rgba(212,175,55,0.3)] transition-all cursor-pointer"
          >
            إغلاق التقرير والعودة
          </button>
        </div>

      </div>
    </div>
  );
}
