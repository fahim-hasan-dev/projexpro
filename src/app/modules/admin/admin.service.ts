import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { IAdmin } from './admin.interface';
import { Admin } from './admin.model';
import { User } from '../user/user.model';
import { ADMIN_ROLES, APPROVAL_STATUS, USER_ROLES, USER_STATUS } from '../../../enum/user';
import { JwtPayload } from 'jsonwebtoken';
import QueryBuilder from '../../builder/QueryBuilder';
import { ServiceRequestModel } from '../serviceRequest/serviceRequest.model';
import { REQUEST_STATUS } from '../serviceRequest/serviceRequest.interface';
import { PropertyModel } from '../property/property.model';
import { InvoiceModel } from '../invoice/invoice.model';
import { INVOICE_STATUS } from '../invoice/invoice.interface';
import { CategoryModel } from '../category/category.model';
import { Subscription } from '../subscription/subscription.model';
import { Payment } from '../payment/payment.model';

const createAdmin = async (payload: IAdmin): Promise<IAdmin> => {
    payload.email = payload.email?.toLowerCase().trim();
    if (payload.contactNumber && !payload.phone) {
        payload.phone = payload.contactNumber;
    }

    const isExist = await Admin.findOne({
        email: payload.email,
        status: { $ne: USER_STATUS.DELETED },
    });

    if (isExist) {
        throw new ApiError(
            StatusCodes.BAD_REQUEST,
            'An admin account with this email already exists.'
        );
    }

    payload.role = payload.role || ADMIN_ROLES.ADMIN;
    payload.verified = true;

    const result = await Admin.create(payload);
    return result;
};

const getAllAdmins = async (query: Record<string, unknown>) => {
    const adminQueryBuilder = new QueryBuilder(
        Admin.find({ status: { $ne: USER_STATUS.DELETED } }).select('-password -authentication'),
        query
    )
        .filter()
        .sort()
        .fields()
        .paginate();

    const admins = await adminQueryBuilder.modelQuery.lean();
    const paginationInfo = await adminQueryBuilder.getPaginationInfo();
    const totalAdmins = await Admin.countDocuments({ status: { $ne: USER_STATUS.DELETED } });

    return {
        admins,
        meta: paginationInfo,
        totalAdmins,
    };
};

const getSingleAdmin = async (id: string) => {
    const result = await Admin.findById(id).select('-password -authentication');
    if (!result) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Admin not found');
    }
    return result;
};

const updateAdmin = async (id: string, payload: Partial<IAdmin>) => {
    const isExist = await Admin.findById(id);
    if (!isExist) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Admin not found');
    }

    const result = await Admin.findByIdAndUpdate(id, payload, { new: true }).select('-password -authentication');
    return result;
};

const deleteAdmin = async (id: string) => {
    const isExist = await Admin.findById(id);
    if (!isExist) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Admin not found');
    }

    if (isExist.role === ADMIN_ROLES.SUPER_ADMIN) {
        throw new ApiError(StatusCodes.FORBIDDEN, 'Super Admin account cannot be deleted.');
    }

    const result = await Admin.findByIdAndUpdate(id, { status: USER_STATUS.DELETED }, { new: true });
    return result;
};

const getAdminProfile = async (user: JwtPayload) => {
    const profile = await Admin.findById(user.authId).lean().select('-password -authentication');
    if (!profile) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Admin profile not found');
    }
    return profile;
};

const updateAdminProfile = async (user: JwtPayload, payload: Partial<IAdmin>) => {
    const isExist = await Admin.findById(user.authId);
    if (!isExist) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Admin profile not found');
    }

    const result = await Admin.findByIdAndUpdate(user.authId, payload, { new: true }).select('-password -authentication');
    return result;
};

const manageUserApproval = async (
    id: string,
    payload: { approvalStatus: APPROVAL_STATUS; rejectionReason?: string }
) => {
    const user = await User.findById(id);
    if (!user) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'User account not found');
    }

    if (user.role !== USER_ROLES.PROPERTY_MANAGER && user.role !== USER_ROLES.SERVICE_PROVIDER) {
        throw new ApiError(StatusCodes.BAD_REQUEST, 'Only Property Managers and Service Providers require approval management');
    }

    const rejectionReason = payload.approvalStatus === APPROVAL_STATUS.REJECTED 
        ? (payload.rejectionReason || 'Application rejected by administrator')
        : '';

    const updateData: Record<string, any> = {
        approvalStatus: payload.approvalStatus,
        rejectionReason,
    };

    updateData['profile.approvalStatus'] = payload.approvalStatus;
    updateData['profile.rejectionReason'] = rejectionReason;

    const result = await User.findByIdAndUpdate(id, updateData, { new: true }).select('-password -authentication');
    return result;
};

const managePropertyManagerApproval = manageUserApproval;

const getAllPropertyManagers = async (query: Record<string, unknown>) => {
    const userQueryBuilder = new QueryBuilder(
        User.find({ role: USER_ROLES.PROPERTY_MANAGER, status: { $ne: USER_STATUS.DELETED } }).select('-password -authentication'),
        query
    )
        .filter()
        .sort()
        .fields()
        .paginate();

    const propertyManagers = await userQueryBuilder.modelQuery.lean();
    const paginationInfo = await userQueryBuilder.getPaginationInfo();
    const totalPropertyManagers = await User.countDocuments({
        role: USER_ROLES.PROPERTY_MANAGER,
        status: { $ne: USER_STATUS.DELETED },
    });

    return {
        propertyManagers,
        meta: paginationInfo,
        totalPropertyManagers,
    };
};

const getAllServiceProviders = async (query: Record<string, unknown>) => {
    const userQueryBuilder = new QueryBuilder(
        User.find({ role: USER_ROLES.SERVICE_PROVIDER, status: { $ne: USER_STATUS.DELETED } }).select('-password -authentication'),
        query
    )
        .filter()
        .sort()
        .fields()
        .paginate();

    const serviceProviders = await userQueryBuilder.modelQuery.lean();
    const paginationInfo = await userQueryBuilder.getPaginationInfo();
    const totalServiceProviders = await User.countDocuments({
        role: USER_ROLES.SERVICE_PROVIDER,
        status: { $ne: USER_STATUS.DELETED },
    });

    return {
        serviceProviders,
        meta: paginationInfo,
        totalServiceProviders,
    };
};

const getDashboardOverview = async () => {
    const workOrders = await ServiceRequestModel.countDocuments({ isDeleted: { $ne: true } });
    const totalProperties = await PropertyModel.countDocuments({ isDeleted: { $ne: true } });
    const propertyPartners = await User.countDocuments({
        role: USER_ROLES.PROPERTY_MANAGER,
        status: { $ne: USER_STATUS.DELETED },
    });

    const paidInvoicesAgg = await InvoiceModel.aggregate([
        { $match: { status: INVOICE_STATUS.PAID } },
        { $group: { _id: null, total: { $sum: '$paidAmount' } } },
    ]);
    const paidInvoicesTotal = paidInvoicesAgg[0]?.total || 0;

    const subscriptionsAgg = await Subscription.aggregate([
        { $match: { status: 'active' } },
        { $group: { _id: null, total: { $sum: '$price' } } },
    ]);
    const subscriptionsTotal = subscriptionsAgg[0]?.total || 0;

    const paymentsAgg = await Payment.aggregate([
        { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);
    const paymentsTotal = paymentsAgg[0]?.total || 0;

    const revenue = Math.max(paymentsTotal, paidInvoicesTotal + subscriptionsTotal);

    const serviceCategories = await CategoryModel.countDocuments({ isActive: true });

    const payoutRequests = await ServiceRequestModel.countDocuments({
        status: { $in: [REQUEST_STATUS.COMPLETED, REQUEST_STATUS.PENDING_APPROVAL] },
        isDeleted: { $ne: true },
    });

    const disputeCenter = await ServiceRequestModel.countDocuments({
        status: { $in: [REQUEST_STATUS.REJECTED, REQUEST_STATUS.CANCELLED] },
        isDeleted: { $ne: true },
    });

    const servicePros = await User.countDocuments({
        role: USER_ROLES.SERVICE_PROVIDER,
        status: { $ne: USER_STATUS.DELETED },
    });

    const vendorBillingAgg = await InvoiceModel.aggregate([
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
    ]);
    const vendorBilling = vendorBillingAgg[0]?.total || 0;

    return {
        workOrders,
        totalProperties,
        propertyPartners,
        revenue,
        serviceCategories,
        payoutRequests,
        disputeCenter,
        servicePros,
        vendorBilling,
    };
};

const getReportsAnalytics = async () => {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const now = new Date();
    const revenueExpensesData = [];

    for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const startOfMonth = new Date(d.getFullYear(), d.getMonth(), 1);
        const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
        const monthLabel = monthNames[d.getMonth()];

        const invoiceRevAgg = await InvoiceModel.aggregate([
            {
                $match: {
                    status: INVOICE_STATUS.PAID,
                    createdAt: { $gte: startOfMonth, $lte: endOfMonth },
                },
            },
            { $group: { _id: null, total: { $sum: '$paidAmount' } } },
        ]);

        const subRevAgg = await Subscription.aggregate([
            {
                $match: {
                    createdAt: { $gte: startOfMonth, $lte: endOfMonth },
                },
            },
            { $group: { _id: null, total: { $sum: '$price' } } },
        ]);

        const paymentRevAgg = await Payment.aggregate([
            {
                $match: {
                    createdAt: { $gte: startOfMonth, $lte: endOfMonth },
                },
            },
            { $group: { _id: null, total: { $sum: '$amount' } } },
        ]);

        const monthRevenue = Math.max(
            (paymentRevAgg[0]?.total || 0),
            (invoiceRevAgg[0]?.total || 0) + (subRevAgg[0]?.total || 0)
        );

        const payoutAgg = await ServiceRequestModel.aggregate([
            {
                $match: {
                    status: REQUEST_STATUS.COMPLETED,
                    updatedAt: { $gte: startOfMonth, $lte: endOfMonth },
                },
            },
            {
                $group: {
                    _id: null,
                    total: {
                        $sum: { $ifNull: ['$finalPayout', { $ifNull: ['$basePayment', 0] }] },
                    },
                },
            },
        ]);
        const monthExpenses = payoutAgg[0]?.total || 0;

        revenueExpensesData.push({
            month: monthLabel,
            revenue: monthRevenue,
            expenses: monthExpenses,
        });
    }

    const serviceCategoryAgg = await ServiceRequestModel.aggregate([
        { $match: { isDeleted: { $ne: true } } },
        {
            $lookup: {
                from: 'properties',
                localField: 'property',
                foreignField: '_id',
                as: 'propertyDoc',
            },
        },
        { $unwind: { path: '$propertyDoc', preserveNullAndEmptyArrays: true } },
        {
            $lookup: {
                from: 'categories',
                localField: 'propertyDoc.category',
                foreignField: '_id',
                as: 'categoryDoc',
            },
        },
        { $unwind: { path: '$categoryDoc', preserveNullAndEmptyArrays: true } },
        {
            $group: {
                _id: { $ifNull: ['$categoryDoc.name', '$issueTitle'] },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
        { $limit: 6 },
    ]);

    const palette = ['#6B21A8', '#F59E0B', '#22C55E', '#3B82F6', '#EF4444', '#8E25E3'];
    let servicesData = serviceCategoryAgg
        .filter((item) => item._id)
        .map((item, index) => ({
            service: item._id,
            count: item.count,
            color: palette[index % palette.length],
        }));

    if (servicesData.length === 0) {
        const topCategories = await CategoryModel.find({ isActive: true }).limit(5).lean();
        if (topCategories.length > 0) {
            servicesData = topCategories.map((c, i) => ({
                service: c.name,
                count: 0,
                color: palette[i % palette.length],
            }));
        } else {
            servicesData = [
                { service: 'Plumbing', count: 0, color: '#6B21A8' },
                { service: 'Electrical', count: 0, color: '#F59E0B' },
                { service: 'HVAC', count: 0, color: '#22C55E' },
                { service: 'Painting', count: 0, color: '#3B82F6' },
                { service: 'Cleaning', count: 0, color: '#EF4444' },
            ];
        }
    }

    const totalRequestsCount = await ServiceRequestModel.countDocuments({ isDeleted: { $ne: true } });

    const recentContractorsRaw = await User.find({
        role: USER_ROLES.SERVICE_PROVIDER,
        status: { $ne: USER_STATUS.DELETED },
    })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();

    const recentContractors = recentContractorsRaw.map((u: any) => {
        const name = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.userName || 'Service Pro';
        const initials = name
            .split(' ')
            .map((n: string) => n[0])
            .join('')
            .toUpperCase()
            .slice(0, 2) || 'SP';

        const appliedDate = u.createdAt
            ? new Date(u.createdAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
              })
            : 'Recent';

        const rawStatus = (u.approvalStatus || u.profile?.approvalStatus || 'pending').toLowerCase();
        let displayStatus = 'Pending';
        let statusBg = 'bg-amber-100/80 text-amber-700';

        if (rawStatus === 'approved') {
            displayStatus = 'Approved';
            statusBg = 'bg-emerald-100/80 text-emerald-700';
        } else if (rawStatus === 'rejected') {
            displayStatus = 'Rejected';
            statusBg = 'bg-red-100/80 text-red-700';
        } else if (rawStatus === 'resubmitted') {
            displayStatus = 'Under Review';
            statusBg = 'bg-blue-100/80 text-blue-700';
        }

        const type = u.profile?.skills?.[0] || u.profile?.companyName || 'General';

        return {
            id: u._id.toString(),
            initials,
            name,
            type,
            applied: appliedDate,
            status: displayStatus,
            statusBg,
        };
    });

    const pendingPMsRaw = await User.find({
        role: USER_ROLES.PROPERTY_MANAGER,
        approvalStatus: { $in: [APPROVAL_STATUS.PENDING, APPROVAL_STATUS.RESUBMITTED] },
        status: { $ne: USER_STATUS.DELETED },
    })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();

    const pendingProperties = pendingPMsRaw.map((u: any) => {
        const name =
            u.profile?.companyName ||
            u.profile?.contactFullName ||
            `${u.firstName || ''} ${u.lastName || ''}`.trim() ||
            'Property Partner';
        const company = `${u.profile?.city || 'Partner'} · ${u.profile?.propertyTypes?.[0] || 'Residential'}`;
        return {
            id: u._id.toString(),
            name,
            company,
        };
    });

    return {
        revenueExpenses: revenueExpensesData,
        requestsByService: servicesData,
        totalRequests: totalRequestsCount,
        recentContractors,
        pendingProperties,
    };
};

const getAdminInvoicesLedger = async (query: Record<string, unknown>) => {
    // 1. Fetch Property Partner Invoices from InvoiceModel
    const invoices = await InvoiceModel.find()
        .populate({
            path: 'property',
            select: 'name title address',
        })
        .populate({
            path: 'serviceRequest',
            select: 'requestNo issueTitle finalPayout basePayment',
        })
        .populate({
            path: 'propertyManager',
            select: 'firstName lastName userName email',
        })
        .populate({
            path: 'serviceProvider',
            select: 'firstName lastName userName email',
        })
        .sort({ createdAt: -1 })
        .lean();

    const propertyInvoices = invoices.map((inv: any) => {
        const pm = inv.propertyManager;
        const pmName = pm
            ? `${pm.firstName || ''} ${pm.lastName || ''}`.trim() || pm.userName || pm.email
            : 'Property Partner';
        const prop = inv.property;
        const propName = prop ? prop.name || prop.title || prop.address : 'Property';
        const sr = inv.serviceRequest;
        const desc = sr?.issueTitle || (inv.items && inv.items[0]?.description) || 'Maintenance Service';
        const isPastDue = inv.dueDate && new Date(inv.dueDate).getTime() < Date.now();
        let displayStatus = 'Billed';
        if (inv.status === 'Paid' || (inv.balanceDue !== undefined && inv.balanceDue <= 0)) {
            displayStatus = 'Paid';
        } else if (isPastDue) {
            displayStatus = 'Overdue';
        } else if (inv.status === 'Unpaid') {
            displayStatus = 'Billed';
        } else {
            displayStatus = inv.status || 'Billed';
        }

        const dateStr = inv.createdAt
            ? new Date(inv.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
            : 'N/A';

        return {
            id: inv.invoiceNo || (inv._id ? inv._id.toString().slice(-6).toUpperCase() : 'INV'),
            date: dateStr,
            description: desc,
            partner: pmName,
            category: 'Work Order Fee',
            amount: inv.totalAmount || 0,
            paymentMethod: inv.stripePaymentIntentId ? 'Credit Card (Stripe)' : 'ACH Bank Transfer',
            status: displayStatus,
            raw: inv,
        };
    });

    // 2. Fetch Vendor Payments (from Service Requests)
    const serviceRequests = await ServiceRequestModel.find({
        isDeleted: { $ne: true },
        assignedProvider: { $ne: null },
    })
        .populate('assignedProvider', 'firstName lastName userName email')
        .populate('property', 'name title address')
        .sort({ createdAt: -1 })
        .lean();

    const vendorPayments = serviceRequests.map((sr: any) => {
        const provider = sr.assignedProvider;
        const vendorName = provider
            ? `${provider.firstName || ''} ${provider.lastName || ''}`.trim() || provider.userName || provider.email
            : 'Assigned Contractor';
        const dateStr = sr.updatedAt || sr.createdAt
            ? new Date(sr.updatedAt || sr.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
            : 'N/A';

        let status = 'Pending Payout';
        if (sr.isPaid) {
            status = 'Paid';
        } else if (sr.status === REQUEST_STATUS.COMPLETED) {
            status = 'Pending Payout';
        } else if (sr.status === REQUEST_STATUS.PENDING_APPROVAL) {
            status = 'Processing';
        } else {
            status = 'Pending Payout';
        }

        const amount = sr.finalPayout || sr.basePayment || 0;

        return {
            id: `PAY-${sr.requestNo || sr._id.toString().slice(-6).toUpperCase()}`,
            date: dateStr,
            vendorName,
            type: 'Direct Deposit',
            workOrder: sr.requestNo ? `${sr.requestNo}` : 'Work Order',
            amount,
            paymentMethod: 'Direct Deposit (Stripe Connect)',
            status,
            raw: sr,
        };
    });

    // 3. Platform Commissions (Calculated from completed work orders / invoices)
    const platformCommissions = invoices
        .filter((inv: any) => inv.totalAmount > 0)
        .map((inv: any) => {
            const dateStr = inv.createdAt
                ? new Date(inv.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                : 'N/A';
            const sr = inv.serviceRequest;
            const prop = inv.property;
            const sp = inv.serviceProvider;
            const totalJobAmount = inv.totalAmount || 0;
            const platformCommission = Math.round(totalJobAmount * 0.1 * 100) / 100;

            return {
                id: `COMM-${inv.invoiceNo || inv._id.toString().slice(-6).toUpperCase()}`,
                date: dateStr,
                workOrder: sr?.requestNo || inv.jobId || 'WO',
                property: prop?.name || prop?.title || 'Property',
                vendorName: sp ? `${sp.firstName || ''} ${sp.lastName || ''}`.trim() || sp.userName : 'Vendor',
                totalJobAmount,
                platformCommission,
                commissionRate: '10%',
                paymentMethod: 'Direct Split',
                status: inv.status === 'Paid' ? 'Collected' : 'Pending',
            };
        });

    // 4. Subscription Billings from Subscription collection
    const subscriptions = await Subscription.find()
        .populate('user', 'firstName lastName userName email')
        .populate('plan', 'name duration isEnterprise')
        .sort({ createdAt: -1 })
        .lean();

    const subscriptionBillings = subscriptions.map((sub: any) => {
        const u = sub.user;
        const partnerName = u
            ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.userName || u.email
            : 'Property Partner';
        const planName = sub.isEnterprise && sub.enterpriseData?.planName
            ? sub.enterpriseData.planName
            : sub.plan?.name || 'Subscription Plan';
        const cycle = sub.plan?.duration && sub.plan.duration >= 365 ? 'Annual' : 'Monthly';
        const amount = sub.isEnterprise && sub.enterpriseData?.totalMonthlySubscription
            ? sub.enterpriseData.totalMonthlySubscription
            : sub.price || 0;
        const dateStr = sub.currentPeriodStart
            ? new Date(sub.currentPeriodStart).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
            : 'N/A';

        let status: 'Active Subscriptions' | 'Trial Periods' | 'Cancelled Plans' = 'Active Subscriptions';
        if (sub.status === 'cancel' || sub.status === 'expired') {
            status = 'Cancelled Plans';
        } else {
            status = 'Active Subscriptions';
        }

        return {
            id: sub.trxId || sub.subscriptionId || `SUB-${sub._id.toString().slice(-6).toUpperCase()}`,
            date: dateStr,
            partner: partnerName,
            planName,
            billingCycle: cycle,
            amount,
            paymentMethod: 'Credit Card (Stripe)',
            status,
            raw: sub,
        };
    });

    // 5. Aggregate Real Stats for Top Cards
    const totalSubscriptionsCount = subscriptions.filter((s: any) => s.status === 'active').length;
    const totalPayoutsSum = vendorPayments
        .filter((v: any) => v.status === 'Paid')
        .reduce((sum: number, v: any) => sum + (v.amount || 0), 0);
    const totalCommissionSum = platformCommissions
        .filter((c: any) => c.status === 'Collected')
        .reduce((sum: number, c: any) => sum + (c.platformCommission || 0), 0);

    const startOfCurrentMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const monthlyPaidInvoices = invoices
        .filter((inv: any) => inv.status === 'Paid' && new Date(inv.updatedAt || inv.createdAt) >= startOfCurrentMonth)
        .reduce((sum: number, inv: any) => sum + (inv.paidAmount || inv.totalAmount || 0), 0);
    const monthlySubscriptions = subscriptions
        .filter((s: any) => s.status === 'active' && new Date(s.currentPeriodStart || s.createdAt) >= startOfCurrentMonth)
        .reduce((sum: number, s: any) => sum + (s.price || 0), 0);
    const currentMonthRevenue = monthlyPaidInvoices + monthlySubscriptions;

    return {
        stats: {
            totalSubscriptions: totalSubscriptionsCount,
            totalPayouts: totalPayoutsSum,
            totalCommissionIncome: totalCommissionSum,
            totalMonthlyRevenue: currentMonthRevenue,
        },
        propertyInvoices,
        vendorPayments,
        platformCommissions,
        subscriptionBillings,
    };
};

export const AdminServices = {
    createAdmin,
    getAllAdmins,
    getSingleAdmin,
    updateAdmin,
    deleteAdmin,
    getAdminProfile,
    updateAdminProfile,
    manageUserApproval,
    managePropertyManagerApproval,
    getAllPropertyManagers,
    getAllServiceProviders,
    getDashboardOverview,
    getReportsAnalytics,
    getAdminInvoicesLedger,
};
