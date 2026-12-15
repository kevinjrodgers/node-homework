const { userSchema } = require("../validation/userSchema");
const prisma = require("../db/prisma");
const crypto = require("crypto");
const util = require("util");
const scrypt = util.promisify(crypto.scrypt);
const { randomUUID } = require("crypto");
const jwt = require('jsonwebtoken');
const { StatusCodes } = require('http-status-codes');
const { alternatives } = require("joi");
const cookieFlags = (req) => {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production", // only when HTTPS is available
    sameSite: "Strict",
  };
};
const { jwtDecode } = require("jwt-decode");

const { OAuth2Client } = require("google-auth-library");

const oAuth2Client = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  'postmessage'
);

const setJwtCookie = (req, res, user) => {
  // Sign JWT
  const payload = { id: user.id, csrfToken: randomUUID() };
  const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }); // 1 hour expiration
  // Set cookie.  Note that the cookie flags have to be different in production and in test.
  res.cookie("jwt", token, { ...cookieFlags(req), maxAge: 3600000 }); // 1 hour expiration
  return payload.csrfToken; // This is needed in the body returned by logon() or register()
};


async function register(req, res, next) {
  if(!req.body) req.body = {};

    let isPerson = false;
  if (req.body.recaptchaToken) {
    const token = req.body.recaptchaToken;
    const params = new URLSearchParams();
    params.append("secret", process.env.RECAPTCHA_SECRET);
    params.append("response", token);
    params.append("remoteip", req.ip);
    const response = await fetch(
      // might throw an error that would cause a 500 from the error handler
      "https://www.google.com/recaptcha/api/siteverify",
      {
        method: "POST",
        body: params.toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
      },
    );
    const data = await response.json();
    if (data.success) isPerson = true;
    delete req.body.recaptchaToken;
  } else if (
    process.env.RECAPTCHA_BYPASS &&
    req.get("X-Recaptcha-Test") === process.env.RECAPTCHA_BYPASS
  ) {
    // might be a test environment
    isPerson = true;
  }
  if (!isPerson) {
    return res
      .status(StatusCodes.BAD_REQUEST)
      .json({ message: "Bot verification failed. Please complete the reCAPTCHA." });
  }

  const { error, value } = userSchema.validate(req.body, {
    abortEarly: false
  });
  if(error) {
    return res.status(400).json({
      message: "Validation failed",
      details: error.details,
    });
  } 

  value.hashedPassword = await hashPassword(value.password);
  // the code to here is like the in-memory version
  let user = null;
  const { name, email, hashedPassword } = value;
  try {
    const result = await prisma.$transaction(async (tx) => {
      user = await tx.user.create({
        data: { name, email, hashedPassword },
        select: { id: true, name: true, email: true, createdAt: true  }
      });
      
      const welcomeTaskData = [
        { title: "Complete your profile", userId: user.id, priority: "medium" },
        { title: "Add your first task", userId: user.id, priority: "high" },
        { title: "Explore the app", userId: user.id, priority: "low" }
      ];
      await tx.task.createMany({ data: welcomeTaskData });

      // Fetch the created tasks to return them
      const welcomeTasks = await tx.task.findMany({
        where: {
          userId: user.id,
          title: { in: welcomeTaskData.map(t => t.title) }
        },
        select: {
          id: true,
          title: true,
          isCompleted: true,
          userId: true,
          priority: true
        }
      });

      return { user: user, welcomeTasks, };
    });

    // otherwise user now contains the new user.  You can return a 201 and the appropriate
    // object.  Be sure to also set global.user_id with the id of the user record you just created. 
    //global.user_id = result.user.id;

    const csrfToken = setJwtCookie(req, res, result.user);

    return res.status(201).json({
      user: result.user,
      welcomeTasks: result.welcomeTasks,
      transactionStatus: "success",
      csrfToken: csrfToken
    });
  } catch(error) { // the email might already be registered
    if(error.name === "PrismaClientKnownRequestError" && error.code === "P2002") { // this means the unique constraint for email was violated
      // here you return the 400 and the error message.  Use a return statement, so that 
      // you don't keep going in this function
      return res.status(400).json({
        message: "Email already registered"
      });
    } else {
      return next(error); // all other errors get passed to the error handler
    }
  }
}

async function logon(req, res) {
  let { email } = req.body;
  const { password } = req.body;
  email = email.toLowerCase();
  const user = await prisma.user.findUnique({ where: { email }});
  // If no user found in database
  if(user === null) { 
    res.status(401).json({
      message: "Invalid email/password", // For testing purposes
    });
    return; 
  }

  // If user exists in database, compare passwords
  const goodCredentials = await comparePassword(password, user.hashedPassword);
  if(goodCredentials) {
        const csrfToken = setJwtCookie(req, res, user);
        //global.user_id = user.id;

        return res.status(200).json({
          name: user.name,
          email: user.email,
          csrfToken: csrfToken
        });
  } else {
        return res.status(401).json({
          message: "Invalid email/password", // For testing purposes
        });
  }
}

async function googleLogon(req, res, next) {
  const { tokens } = await oAuth2Client.getToken(req.body.code);
  console.log(jwtDecode(tokens.id_token));
  const newUser = jwtDecode(tokens.id_token);
  const { email, name } = newUser;
  console.log("Name: " + name);
  console.log("Email: " + email);

  // Check if the user exists in the database
  const user = await prisma.user.findUnique({ where: { email }});
  // If no user found in database
  if(user === null) { 
    try {
    const result = await prisma.$transaction(async (tx) => {
      const hashedPassword = "Abc123!";
      const newDBUser = await tx.user.create({
        data: { name, email, hashedPassword },
        select: { id: true, name: true, email: true, createdAt: true  }
      });
      
      const welcomeTaskData = [
        { title: "Complete your profile", userId: newDBUser.id, priority: "medium" },
        { title: "Add your first task", userId: newDBUser.id, priority: "high" },
        { title: "Explore the app", userId: newDBUser.id, priority: "low" }
      ];
      await tx.task.createMany({ data: welcomeTaskData });

      // Fetch the created tasks to return them
      const welcomeTasks = await tx.task.findMany({
        where: {
          userId: newDBUser.id,
          title: { in: welcomeTaskData.map(t => t.title) }
        },
        select: {
          id: true,
          title: true,
          isCompleted: true,
          userId: true,
          priority: true
        }
      });

      return { user: newDBUser, welcomeTasks, };
    });

    // Otherwise user now contains the new user.  You can return a 201 and the appropriate object.  

    const csrfToken = setJwtCookie(req, res, result.user);

    return res.status(201).json({
      user: result.user,
      welcomeTasks: result.welcomeTasks,
      transactionStatus: "success",
      csrfToken: csrfToken
    });
  } catch(error) { // the email might already be registered
    if(error.name === "PrismaClientKnownRequestError" && error.code === "P2002") { // this means the unique constraint for email was violated
      // here you return the 400 and the error message.  Use a return statement, so that 
      // you don't keep going in this function
      return res.status(400).json({
        message: "Email already registered"
      });
    } else {
      return next(error); // all other errors get passed to the error handler
    }

  }
} else {
  // If the user exists in the database
  const csrfToken = setJwtCookie(req, res, user);

  return res.status(200).json({
    name: user.name,
    email: user.email,
    csrfToken: csrfToken
  });
  }
}

function logoff(req, res) {
  //global.user_id = null;
  res.clearCookie("jwt", cookieFlags(req));
  res.status(200).json({
    message: "Logoff successful"
  });
}

// Creates a salt, hashes the password, and returns the stored hash string
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt}:${derivedKey.toString("hex")}`;
}

async function comparePassword(inputPassword, storedHash) {
  const [salt, key] = storedHash.split(":");
  const keyBuffer = Buffer.from(key, "hex");
  const derivedKey = await scrypt(inputPassword, salt, 64);
  return crypto.timingSafeEqual(keyBuffer, derivedKey);
}

module.exports = {
  register,
  logon,
  googleLogon,
  logoff
}