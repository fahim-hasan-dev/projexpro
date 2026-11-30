import { StatusCodes } from "http-status-codes";
import { Types } from "mongoose";
import ApiError from "../../../errors/ApiError";
import QueryBuilder from "../../builder/QueryBuilder";
import { IProperty } from "./property.interface";
import { PropertyModel } from "./property.model";
import { CategoryModel } from "../category/category.model";
import { User } from "../user/user.model";
import { IPlan } from "../plan/plan.interface";
import { syncStripeSubscriptionQuantity } from "../subscription/subscription.utils";
import { ServiceRequestModel } from "../serviceRequest/serviceRequest.model";
import { REQUEST_STATUS } from "../serviceRequest/serviceRequest.interface";
import { Notification } from "../notification/notification.model";

// Helper to calculate total active units for a property manager
const getManagerTotalUnits = async (userId: string): Promise<number> => {
  const result = await PropertyModel.aggregate([
    { $match: { user: new Types.ObjectId(userId), isDeleted: false } },
    {
      $group: {
        _id: null,
        total: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$totalUnits", null] },
                  { $eq: ["$totalUnits", undefined] },
                  { $lte: ["$totalUnits", 0] },
                ],
              },
              1,
              "$totalUnits",
            ],
          },
        },
      },
    },
  ]);
  return result[0]?.total || 0;
};

// Helper to update totalUnitsUsed on user document
const syncUserTotalUnits = async (userId: string): Promise<number> => {
  const totalUnits = await getManagerTotalUnits(userId);
  await User.findByIdAndUpdate(userId, { 
    totalUnitsUsed: totalUnits,
    "profile.activeUnits": totalUnits
  });
  await syncStripeSubscriptionQuantity(userId, totalUnits);
  return totalUnits;
};

// Create property (Property Manager only)
const createProperty = async (userId: string, payload: IProperty) => {
  // Verify category & subCategory existence
  const categoryExists = await CategoryModel.findById(payload.category);
  if (!categoryExists) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Category not found");
  }

  const subCategoryExists = await CategoryModel.findById(payload.subCategory);
  if (!subCategoryExists) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Sub-category not found");
  }

  // Fetch user and check subscription maxUnits limit
  const user = await User.findById(userId).populate<{ subscription: { plan: IPlan } }>("subscription.plan");
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found");
  }

  const newPropertyUnits = payload.totalUnits && payload.totalUnits > 0 ? payload.totalUnits : 1;
  const currentTotalUnits = await getManagerTotalUnits(userId);
  const projectedTotalUnits = currentTotalUnits + newPropertyUnits;

  if (user.subscription && user.subscription.plan && typeof user.subscription.plan === 'object') {
    const planMaxUnits = user.subscription.plan.maxUnits;
    if (planMaxUnits !== undefined && planMaxUnits > 0) {
      if (projectedTotalUnits > planMaxUnits) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `Adding this property (${newPropertyUnits} unit${newPropertyUnits > 1 ? 's' : ''}) exceeds your subscription plan limit of ${planMaxUnits} units. Current units used: ${currentTotalUnits}, total after addition would be: ${projectedTotalUnits}.`
        );
      }
    }
  }

  payload.user = userId as any;

  const result = await PropertyModel.create(payload);

  // Sync user's totalUnitsUsed field
  await syncUserTotalUnits(userId);

  return result;
};

// Get all properties with filtering, search, pagination
const getAllProperties = async (query: Record<string, unknown>, userId?: string, isManagerOnly: boolean = false) => {
  const searchFields = ["name", "address", "unitSuiteNo", "floorRange"];
  let baseQuery: Record<string, unknown> = { isDeleted: false };

  // If requested by a Property Manager, limit to their own properties
  if (isManagerOnly && userId) {
    baseQuery.user = userId;
  }

  const propertyQuery = new QueryBuilder(
    PropertyModel.find(baseQuery)
      .populate("user", "firstName lastName userName email phone contactNumber image role totalUnitsUsed")
      .populate("category", "name image")
      .populate("subCategory", "name image"),
    query
  )
    .search(searchFields)
    .filter()
    .sort()
    .fields()
    .paginate();

  const properties = await propertyQuery.modelQuery.lean();
  const paginationInfo = await propertyQuery.getPaginationInfo();
  const totalProperties = await PropertyModel.countDocuments(baseQuery);

  return {
    properties,
    meta: paginationInfo,
    totalProperties,
  };
};

// Get single property by ID
const getSingleProperty = async (id: string, userId?: string, isManagerOnly: boolean = false) => {
  const property = await PropertyModel.findOne({ _id: id, isDeleted: false })
    .populate("user", "firstName lastName userName email phone contactNumber image role totalUnitsUsed")
    .populate("category", "name image")
    .populate("subCategory", "name image");

  if (!property) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Property not found");
  }

  if (isManagerOnly && userId && property.user._id.toString() !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Access denied. You do not own this property.");
  }

  return property;
};

// Update property
const updateProperty = async (id: string, userId: string, payload: Partial<IProperty>, isAdmin: boolean = false) => {
  const property = await PropertyModel.findOne({ _id: id, isDeleted: false });
  if (!property) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Property not found");
  }

  if (!isAdmin && property.user.toString() !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Access denied. You can only update your own property.");
  }

  if (payload.category) {
    const categoryExists = await CategoryModel.findById(payload.category);
    if (!categoryExists) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Category not found");
    }
  }

  if (payload.subCategory) {
    const subCategoryExists = await CategoryModel.findById(payload.subCategory);
    if (!subCategoryExists) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Sub-category not found");
    }
  }

  // Validate unit limit if totalUnits is being updated
  const propertyOwnerId = property.user.toString();
  if (payload.totalUnits !== undefined && payload.totalUnits !== property.totalUnits) {
    const oldUnits = property.totalUnits && property.totalUnits > 0 ? property.totalUnits : 1;
    const newUnits = payload.totalUnits && payload.totalUnits > 0 ? payload.totalUnits : 1;
    const unitDifference = newUnits - oldUnits;

    if (unitDifference > 0) {
      const user = await User.findById(propertyOwnerId).populate<{ subscription: { plan: IPlan } }>("subscription.plan");
      if (user && user.subscription && user.subscription.plan && typeof user.subscription.plan === 'object') {
        const planMaxUnits = user.subscription.plan.maxUnits;
        if (planMaxUnits !== undefined && planMaxUnits > 0) {
          const currentTotalUnits = await getManagerTotalUnits(propertyOwnerId);
          const projectedTotalUnits = currentTotalUnits + unitDifference;
          if (projectedTotalUnits > planMaxUnits) {
            throw new ApiError(
              StatusCodes.BAD_REQUEST,
              `Updating property total units to ${newUnits} exceeds your subscription plan limit of ${planMaxUnits} units. Current units used: ${currentTotalUnits}, total after update would be: ${projectedTotalUnits}.`
            );
          }
        }
      }
    }
  }

  const result = await PropertyModel.findByIdAndUpdate(id, payload, { new: true })
    .populate("user", "firstName lastName userName email phone contactNumber image role totalUnitsUsed")
    .populate("category", "name image")
    .populate("subCategory", "name image");

  // Sync owner's totalUnitsUsed
  await syncUserTotalUnits(propertyOwnerId);

  return result;
};

// Delete property (Soft delete)
const deleteProperty = async (id: string, userId: string, isAdmin: boolean = false) => {
  const property = await PropertyModel.findOne({ _id: id, isDeleted: false });
  if (!property) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Property not found");
  }

  if (!isAdmin && property.user.toString() !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Access denied. You can only delete your own property.");
  }

  const propertyOwnerId = property.user.toString();

  const result = await PropertyModel.findByIdAndUpdate(
    id,
    { isDeleted: true },
    { new: true }
  );

  // Sync owner's totalUnitsUsed after deletion
  await syncUserTotalUnits(propertyOwnerId);

  return result;
};

// Property Manager Dashboard Overview
const getPropertyManagerOverview = async (userId: string) => {
  const userIdObj = new Types.ObjectId(userId);
  const now = new Date();

  // 1. Properties & Units
  const totalProperties = await PropertyModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
  });
  const totalUnits = await getManagerTotalUnits(userId);

  // 2. Service Requests counts
  const approvalsRequired = await ServiceRequestModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
    status: REQUEST_STATUS.PENDING_APPROVAL,
  });

  const activeJobs = await ServiceRequestModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
    status: {
      $in: [
        REQUEST_STATUS.PENDING,
        REQUEST_STATUS.ASSIGNED,
        REQUEST_STATUS.ACCEPTED,
        REQUEST_STATUS.IN_PROGRESS,
      ],
    },
  });

  const urgentJobs = await ServiceRequestModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
    status: {
      $in: [
        REQUEST_STATUS.PENDING,
        REQUEST_STATUS.ASSIGNED,
        REQUEST_STATUS.ACCEPTED,
        REQUEST_STATUS.IN_PROGRESS,
      ],
    },
    priority: "Urgent",
  });

  const completedJobs = await ServiceRequestModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
    status: REQUEST_STATUS.COMPLETED,
  });

  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const completedThisMonth = await ServiceRequestModel.countDocuments({
    user: userIdObj,
    isDeleted: false,
    status: REQUEST_STATUS.COMPLETED,
    updatedAt: { $gte: startOfMonth, $lte: endOfMonth },
  });

  // 3. Monthly Service Request Volume for the current year
  const currentYear = now.getFullYear();
  const startOfYear = new Date(currentYear, 0, 1);
  const endOfYear = new Date(currentYear, 11, 31, 23, 59, 59, 999);

  const monthlyAgg = await ServiceRequestModel.aggregate([
    {
      $match: {
        user: userIdObj,
        isDeleted: false,
        createdAt: { $gte: startOfYear, $lte: endOfYear },
      },
    },
    {
      $group: {
        _id: { $month: "$createdAt" },
        count: { $sum: 1 },
      },
    },
  ]);

  const monthNames = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  ];
  const monthlyMap: Record<number, number> = {};
  monthlyAgg.forEach((item) => {
    monthlyMap[item._id] = item.count;
  });

  const serviceRequestsVolume = monthNames.map((month, idx) => ({
    month,
    volume: monthlyMap[idx + 1] || 0,
  }));

  // 4. Recent Activity
  const notifications = await Notification.find({ receiver: userIdObj })
    .sort({ createdAt: -1 })
    .limit(6)
    .lean();

  const timeAgo = (date: Date) => {
    const diffMs = Date.now() - new Date(date).getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (diffDay > 1) return `${diffDay} days ago`;
    if (diffDay === 1) return "1 day ago";
    if (diffHour > 1) return `${diffHour} hours ago`;
    if (diffHour === 1) return "1 hour ago";
    if (diffMin > 1) return `${diffMin} mins ago`;
    return "Just now";
  };

  const activities: Array<{
    id: string;
    text: string;
    time: string;
    type: "wrench" | "building" | "receipt" | "check";
  }> = [];

  if (notifications && notifications.length > 0) {
    notifications.forEach((n) => {
      let type: "wrench" | "building" | "receipt" | "check" = "wrench";
      const titleLower = (n.title || "").toLowerCase();
      const msgLower = (n.message || "").toLowerCase();
      if (titleLower.includes("invoice") || msgLower.includes("invoice") || msgLower.includes("bill")) {
        type = "receipt";
      } else if (titleLower.includes("property") || msgLower.includes("property")) {
        type = "building";
      } else if (titleLower.includes("completed") || titleLower.includes("approved") || titleLower.includes("resolved")) {
        type = "check";
      }
      activities.push({
        id: (n as any)._id.toString(),
        text: n.message || n.title,
        time: timeAgo((n as any).createdAt || new Date()),
        type,
      });
    });
  }

  // If fewer than 5 activities, supplement with recent service requests
  if (activities.length < 5) {
    const recentRequests = await ServiceRequestModel.find({
      user: userIdObj,
      isDeleted: false,
    })
      .sort({ updatedAt: -1 })
      .limit(5 - activities.length)
      .populate("property", "name")
      .populate("assignedProvider", "firstName lastName userName")
      .lean();

    recentRequests.forEach((req) => {
      const propName = (req.property as any)?.name || "Property";
      let text = `Service request ${req.requestNo} for ${propName}: ${req.issueTitle}`;
      let type: "wrench" | "building" | "receipt" | "check" = "wrench";

      if (req.status === REQUEST_STATUS.COMPLETED) {
        text = `Service request ${req.requestNo} completed for ${propName}`;
        type = "check";
      } else if (req.status === REQUEST_STATUS.PENDING_APPROVAL) {
        text = `Service request ${req.requestNo} completed by provider, awaiting approval`;
        type = "receipt";
      } else if (req.status === REQUEST_STATUS.ASSIGNED || req.status === REQUEST_STATUS.ACCEPTED) {
        const provName = (req.assignedProvider as any)?.firstName || "Provider";
        text = `Service request ${req.requestNo} assigned to ${provName}`;
        type = "wrench";
      } else if (req.status === REQUEST_STATUS.IN_PROGRESS) {
        text = `Service request ${req.requestNo} in progress at ${propName}`;
        type = "wrench";
      }

      activities.push({
        id: (req as any)._id.toString(),
        text,
        time: timeAgo((req as any).updatedAt || (req as any).createdAt || new Date()),
        type,
      });
    });
  }

  // If still fewer than 5, supplement with properties
  if (activities.length < 5) {
    const recentProps = await PropertyModel.find({
      user: userIdObj,
      isDeleted: false,
    })
      .sort({ createdAt: -1 })
      .limit(5 - activities.length)
      .lean();

    recentProps.forEach((p) => {
      activities.push({
        id: (p as any)._id.toString(),
        text: `New property ${p.name || "Property"} added`,
        time: timeAgo((p as any).createdAt || new Date()),
        type: "building",
      });
    });
  }

  return {
    stats: {
      approvalsRequired,
      activeJobs,
      urgentJobs,
      completedJobs,
      completedThisMonth,
      totalProperties,
      totalUnits,
    },
    serviceRequestsVolume,
    recentActivities: activities,
  };
};

export const PropertyServices = {
  createProperty,
  getAllProperties,
  getSingleProperty,
  updateProperty,
  deleteProperty,
  getPropertyManagerOverview,
};
