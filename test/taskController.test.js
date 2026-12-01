require("dotenv").config();
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // point to the test database!
const prisma = require("../db/prisma");
const httpMocks = require("node-mocks-http");
const EventEmitter = require("events").EventEmitter;
const waitForRouteHandlerCompletion = require("./waitForRouteHandlerCompletion");

const {
  index,
  show,
  create,
  update,
  deleteTask,
} = require("../controllers/taskController");

// a few useful globals
let user1 = null;
let user2 = null;
let saveRes = null;
let saveData = null;
let saveTaskId = null;

beforeAll(async () => {
  // clear database
  await prisma.task.deleteMany(); // delete all tasks
  await prisma.user.deleteMany(); // delete all users
  user1 = await prisma.user.create({data: { name: "Bob",
    email: "bob@sample.com", hashedPassword: "nonsense"}});
  user2 = await prisma.user.create({data: { name: "Alice",
    email: "alice@sample.com", hashedPassword: "nonsense"}});
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("testing task creation", () => {
  it("14. Can't create a task without a user id", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "first task" },
    });
    saveRes = httpMocks.createResponse({eventEmitter: EventEmitter});
    expect.assertions(1);
    try {
      await waitForRouteHandlerCompletion(create, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("TypeError");
    }
  });
  it("15. Can't create a task with a bogus user id", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "first task" },
      user: { id: -1 },
    });
    saveRes = httpMocks.createResponse({eventEmitter: EventEmitter});
    expect.assertions(1);
    try {
      await waitForRouteHandlerCompletion(create, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("PrismaClientKnownRequestError");
    }
  });
  it("16. If you have a valid user id, create() succeeds (res.statusCode should be 201)", async () => {
    const req = httpMocks.createRequest({
      method: "POST",
      body: { title: "Successful task" },
      user: { id: user1.id },
    });
    saveRes = httpMocks.createResponse({eventEmitter: EventEmitter});
    try {
      await waitForRouteHandlerCompletion(create, req, saveRes);
    } catch (e) {
      expect(e.name).toBe("PrismaClientKnownRequestError");
    }
    expect(saveRes.statusCode).toBe(201);
  });
  it("17. The object returned from the create() call has the expected title.", async () => {
    saveData = saveRes._getJSONData();
    expect(saveData.title).toBe("Successful task");
  });
  it("18. The object has the right value for isCompleted.", async () => {
    saveData = saveRes._getJSONData();
    expect(saveData.isCompleted).toBe(false);
  });
  it("19. The object does not have any value for userId.", async () => {
    saveData = saveRes._getJSONData();
    expect(saveData.userId).toBeFalsy();
  });
})