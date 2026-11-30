import { NextFunction, Request, Response } from 'express'
import { StatusCodes } from 'http-status-codes'
import { Secret } from 'jsonwebtoken'
import config from '../../config'
import { jwtHelper } from '../../helpers/jwtHelper'
import ApiError from '../../errors/ApiError'

const auth =
    (...roles: string[]) =>
        async (req: Request, res: Response, next: NextFunction) => {
            try {
                const tokenWithBearer = req.headers.authorization

                if (!tokenWithBearer) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Token not found!')
                }

                if (!tokenWithBearer.startsWith('Bearer ')) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Invalid authorization format. Expected Bearer <token>')
                }

                const token = tokenWithBearer.split(' ')[1]
                if (!token) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Token is missing')
                }

                try {
                    // Verify token
                    const verifyUser = jwtHelper.verifyToken(
                        token,
                        config.jwt.jwt_secret as Secret,
                    )

                    // Set user to header
                    req.user = verifyUser

                    // Guard user
                    if (roles.length && !roles.includes(verifyUser.role)) {
                        throw new ApiError(
                            StatusCodes.FORBIDDEN,
                            "You don't have permission to access this API",
                        )
                    }

                    next()
                } catch (error) {
                    if (error instanceof Error && error.name === 'TokenExpiredError') {
                        throw new ApiError(StatusCodes.UNAUTHORIZED, 'Access Token has expired')
                    }
                    if (error instanceof Error && error.name === 'JsonWebTokenError') {
                        throw new ApiError(StatusCodes.UNAUTHORIZED, 'Invalid Access Token')
                    }
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Authentication failed')
                }
            } catch (error) {
                next(error)
            }
        }

export default auth



//this temp auth middleware is created for temporary user verification before creating a new user
//in the future, we will use the auth middleware above

export const tempAuth =
    (...roles: string[]) =>
        async (req: Request, res: Response, next: NextFunction) => {
            try {
                const tokenWithBearer = req.headers.authorization
                if (!tokenWithBearer) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Token not found!')
                }

                if (!tokenWithBearer.startsWith('Bearer ')) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Invalid authorization format. Expected Bearer <token>')
                }

                const token = tokenWithBearer.split(' ')[1]
                if (!token) {
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Token is missing')
                }

                try {
                    // Verify token
                    const verifyUser = jwtHelper.verifyToken(
                        token,
                        config.jwt.temp_jwt_secret as Secret,
                    )

                    // Set user to header
                    req.user = verifyUser

                    // Guard user
                    if (roles.length && !roles.includes(verifyUser.role)) {
                        throw new ApiError(
                            StatusCodes.FORBIDDEN,
                            "You don't have permission to access this API",
                        )
                    }

                    next()
                } catch (error) {
                    if (error instanceof Error && error.name === 'TokenExpiredError') {
                        throw new ApiError(StatusCodes.UNAUTHORIZED, 'Access Token has expired')
                    }
                    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Invalid Access Token')
                }
            } catch (error) {
                next(error)
            }
        }
